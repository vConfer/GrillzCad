/** Fit check: how a grill sits on its scan, how it comes off, and relief of the inside. */
import { Matrix4, Vector3 } from 'three'
import { runOp } from './api'
import { encode, job, lockedCheck, meshAt, update, type MeshObject } from './actions'
import type { MeshData } from './meshData'
import { directionOf, INNER, tiltOf, type Regions } from './regions'
import { activeMesh, get, objectById, set, toast, type FitTool, type SceneObject } from './store'

/** What a result was measured on. It no longer counts once one of these changed. */
interface Basis { id: string; mesh: MeshData; shape: number; matrix: string }
const basis = (o: MeshObject): Basis => ({ id: o.id, mesh: o.mesh, shape: o.mesh.shapeVersion, matrix: o.matrix.join() })
function holds(b: Basis) {
  const o = objectById(b.id)
  return !!o && o.mesh === b.mesh && b.mesh.shapeVersion === b.shape && o.matrix.join() === b.matrix
}

export interface FitResult {
  grill: Basis; scan: Basis; direction: number[]
  /** mm to the scan per vertex, negative inside a tooth */
  clearance: Float32Array
  wall: Float32Array
  /** one row per lift; depth inside a tooth in steps of `unit` mm */
  depth: Uint8Array; unit: number; lifts: Float32Array
  area: Float32Array
  /** 1 along the rounded edge, where the wall does not count */
  edge: Uint8Array
}
export interface UndercutResult { scan: Basis; direction: number[]; teeth: number[]; depth: Float32Array }

export const setFit = (v: Partial<FitTool>) => set((s) => ({ fit: { ...s.fit, ...v } }))
export const fitDirection = (f = get().fit) => directionOf(f.tilt_front, f.tilt_side)
const sameWay = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.99999

export const isGrill = (o: SceneObject | null | undefined) => o?.regions?.kind === 'shell'
/** The grill and the scan the panel works on: what the user chose, or the obvious pair. */
export function fitPair(s = get()): { grill: MeshObject | null; scan: MeshObject | null } {
  const meshes = s.objects.filter((o) => o.mesh) as MeshObject[], by = (id: string | null) => meshes.find((o) => o.id === id) ?? null
  const active = activeMesh(s)
  const grill = by(s.fit.grill) ?? (isGrill(active) ? active : null) ?? meshes.filter(isGrill).at(-1) ?? null
  const source = grill?.regions?.kind === 'shell' ? by(grill.regions.source) : null
  const others = meshes.filter((o) => o !== grill && !isGrill(o) && !(o.regions?.kind === 'teeth' && o.regions.guide))
  const scan = by(s.fit.scan) ?? source ?? others.find((o) => o.regions?.kind === 'teeth') ??
    others.reduce<MeshObject | null>((a, o) => (!a || o.mesh.triangleCount > a.mesh.triangleCount ? o : a), null)
  return { grill: grill === scan ? null : grill, scan }
}

/** The last check, if it still describes the design. */
export function currentFit(): FitResult | null {
  const r = get().fitResult, p = fitPair()
  return r && holds(r.grill) && holds(r.scan) && p.grill?.id === r.grill.id && p.scan?.id === r.scan.id ? r : null
}
export const pathHolds = (r: FitResult) => sameWay(r.direction, fitDirection())
export function currentUndercut(): UndercutResult | null {
  const r = get().undercutResult
  return r && holds(r.scan) && fitPair().scan?.id === r.scan.id && sameWay(r.direction, fitDirection()) ? r : null
}

function pair() {
  const { grill, scan } = fitPair()
  if (!grill || !scan) { toast('info', 'A fit check needs a grill and the scan it belongs to.'); return null }
  return { grill, scan, e: encode([grill, scan]) }
}

export async function checkFit(show?: FitTool['show']) {
  const p = pair()
  if (!p) return
  const direction = fitDirection()
  const r = await job('Checking the fit', (c) =>
    runOp<{ direction: number[]; depth_unit: number }>('fit_check', { ...p.e.meta, params: { direction } }, p.e.arrays, c), [p.grill, p.scan])
  if (!r) return
  const a = r.arrays
  set({ fitResult: {
    grill: basis(p.grill), scan: basis(p.scan), direction: r.meta.direction, unit: r.meta.depth_unit, clearance: a.clearance as Float32Array,
    wall: a.wall as Float32Array, depth: a.depth as Uint8Array, lifts: a.lifts as Float32Array, area: vertexArea(p.grill.mesh), edge: a.edge as Uint8Array,
  } })
  setFit({ lift: 0, ...(show ? { show } : get().fit.show === 'undercut' ? { show: 'clearance' as const } : {}) })
}

/** The teeth under a grill, found by looking from its inside to the scan. */
export function coveredTeeth(grill: MeshObject, scan: MeshObject): number[] {
  const inner: number[] = [], { labels, positions } = grill.mesh
  for (let v = 0; v < labels.length; v++) if (labels[v] === INNER) inner.push(v)
  const m = new Matrix4().fromArray(scan.matrix).invert().multiply(new Matrix4().fromArray(grill.matrix)), step = Math.max(1, Math.floor(inner.length / 3000))
  const count = new Map<number, number>(), q = new Vector3(), hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  let n = 0
  for (let i = 0; i < inner.length; i += step, n++) {
    if (!scan.mesh.bvh.closestPointToPoint(q.fromArray(positions, inner[i] * 3).applyMatrix4(m), hit, 0, 3)) continue
    const l = scan.mesh.labels[scan.mesh.index[hit.faceIndex * 3]]
    if (l) count.set(l, (count.get(l) ?? 0) + 1)
  }
  return [...count].filter(([, c]) => c > n * 0.02).map(([l]) => l).sort((a, b) => a - b)
}
/** Teeth that matter for the direction: under the grill, else the picked ones; empty means all. */
function teethInPlay(scan: MeshObject): number[] {
  const { grill } = fitPair(), { teeth } = get(), under = grill && isGrill(grill) ? coveredTeeth(grill, scan) : []
  return under.length ? under : teeth.of === scan.id ? teeth.selected : []
}

export async function mapUndercuts() {
  const { scan } = fitPair()
  if (!scan) return toast('info', 'Import a scan first.')
  if (scan.regions?.kind !== 'teeth') return toast('info', 'Find the teeth on the scan first (T).')
  const e = encode([scan]), direction = fitDirection(), only = teethInPlay(scan)
  const r = await job('Finding undercuts', (c) =>
    runOp('undercuts', { ...e.meta, params: { direction, teeth: only } }, e.arrays, c), [scan])
  if (!r) return
  set({ undercutResult: { scan: basis(scan), direction, teeth: only, depth: r.arrays.undercut as Float32Array } })
  setFit({ show: 'undercut', lift: 0 })
}

/** For grills made in another program: find the side that faces the teeth. */
export async function findFitSurface() {
  const p = pair()
  if (!p || lockedCheck([p.grill])) return
  const { grill, scan } = p
  const r = await job('Finding the fitting surface', (c) => runOp('fit_surface', p.e.meta, p.e.arrays, c), [grill, scan])
  if (!r) return
  const labels = r.arrays.labels0 as Uint8Array, m = grill.mesh
  const mesh = await job('Finding the fitting surface', async () => meshAt({ v0: m.positions.slice(), f0: m.index.slice(), labels0: labels }, 0, m.mask.slice()))
  const regions: Regions = { kind: 'shell', locked: true, report: null, settings: null, source: scan.id, direction: fitDirection(), guide: grill.regions?.kind === 'shell' ? grill.regions.guide : undefined }
  if (mesh) update('Find fitting surface', [grill.id], { mesh, regions })
}

export async function bestDirection() {
  const { scan } = fitPair()
  if (scan?.regions?.kind !== 'teeth') return toast('info', 'Find the teeth on the scan first (T).')
  const only = teethInPlay(scan), picked = only.length ? only : scan.regions.teeth.map((t) => t.label)
  const e = encode([scan])
  const r = await job('Finding the best direction', (c) =>
    runOp<{ direction: number[] }>('insertion_direction', { ...e.meta, params: { teeth: picked } }, e.arrays, c), [scan])
  if (r) useDirection(r.meta.direction)
}
export function useDirection(d: number[]) {
  const t = tiltOf(d)
  setFit({ tilt_front: Math.round(t.front * 10) / 10, tilt_side: Math.round(t.side * 10) / 10 })
}

export type ReliefArea = 'masked' | 'all' | 'tight' | 'path'
export async function relieve(area: ReliefArea) {
  const p = pair(), f = get().fit
  if (!p || lockedCheck([p.grill])) return
  const { grill } = p
  if (area === 'masked') p.e.arrays.mask = grill.mesh.mask
  const amount = area === 'tight' ? f.low : area === 'path' ? f.grip : f.relief
  const r = await job('Making room', async (c) => {
    const x = await runOp<{ moved_max: number; moved_area: number }>('relief',
      { ...p.e.meta, params: { area, amount, min_wall: f.wall, direction: fitDirection() } }, p.e.arrays, c)
    return { ...x.meta, mesh: await meshAt(x.arrays, 0) }
  }, [grill, p.scan])
  if (!r) return
  const regions = grill.regions?.kind === 'shell' ? { ...grill.regions, report: null } : grill.regions
  update('Relief', [grill.id], { mesh: r.mesh, regions })
  toast('ok', `The inside moved by up to ${r.moved_max.toFixed(2)} mm over ${r.moved_area.toFixed(0)} mm². Measuring again.`)
  await checkFit()
}

// ---- numbers and colours ------------------------------------------------------------------------
export function vertexArea(m: MeshData): Float32Array {
  const out = new Float32Array(m.vertexCount), { positions: p, index } = m, a = new Vector3(), b = new Vector3(), c = new Vector3()
  for (let i = 0; i < index.length; i += 3) {
    a.fromArray(p, index[i] * 3); b.fromArray(p, index[i + 1] * 3).sub(a); c.fromArray(p, index[i + 2] * 3).sub(a)
    const s = b.cross(c).length() / 6
    for (let k = 0; k < 3; k++) out[index[i + k]] += s
  }
  return out
}

/** Colour codes of the maps; 0 leaves the material as it is. */
export const RED = 1, YELLOW = 2, GREEN = 3, BLUE = 4
export const FIT_COLORS: [number, number, number, number, number][] = [
  [RED, 0.92, 0.2, 0.17, 1], [YELLOW, 0.96, 0.78, 0.16, 1], [GREEN, 0.27, 0.72, 0.4, 1], [BLUE, 0.27, 0.5, 0.95, 1],
]
/** An overlap below this is rounding in the measurement. */
export const TOUCH = 0.003

export const clearanceCode = (d: number, f: Pick<FitTool, 'low' | 'high'>) => (d < -TOUCH ? RED : d < f.low ? YELLOW : d <= f.high ? GREEN : BLUE)
export const wallCode = (t: number, min: number) => (t < min ? RED : t < min * 1.25 ? YELLOW : t <= min * 3 ? GREEN : BLUE)
export const gripCode = (d: number, limit: number) => (d > limit ? RED : d > TOUCH ? YELLOW : GREEN)
export const undercutCode = (d: number, grip: number) => (d < 0.02 ? GREEN : d <= grip ? YELLOW : RED)

/** Row of the depth table for a lift in mm. */
export function liftRow(lifts: Float32Array, lift: number) {
  let best = 0
  for (let i = 1; i < lifts.length; i++) if (Math.abs(lifts[i] - lift) < Math.abs(lifts[best] - lift)) best = i
  return best
}

/** Colour code per vertex of the grill, for the map that is shown. */
export function fitTint(r: FitResult, f: FitTool): Uint8Array | null {
  const { labels } = r.grill.mesh, n = labels.length, out = new Uint8Array(n)
  if (f.show === 'clearance') {
    for (let v = 0; v < n; v++) out[v] = labels[v] === INNER ? clearanceCode(r.clearance[v], f) : r.clearance[v] < -TOUCH ? RED : 0
  } else if (f.show === 'wall') for (let v = 0; v < n; v++) out[v] = r.edge[v] ? 0 : wallCode(r.wall[v], f.wall)
  else if (f.show === 'path' && pathHolds(r)) {
    const row = liftRow(r.lifts, f.lift) * n
    for (let v = 0; v < n; v++) out[v] = gripCode(r.depth[row + v] * r.unit, f.grip)
  } else return null
  return out
}
export function undercutTint(r: UndercutResult, f: FitTool, labels: Uint8Array): Uint8Array {
  const only = r.teeth.length ? new Set(r.teeth) : null
  return labels.map((l, v) => (!l || (only && !only.has(l)) ? 0 : undercutCode(r.depth[v], f.grip)))
}

export interface FitSummary {
  /** share of the fitting surface per colour code */
  share: number[]; smallest: number; typical: number; overlap: number
  wallMin: number; thinArea: number
  /** the most the grill has to give on its way off, and where on that way */
  grip: number; gripAt: number; clear: number
}
export function summarize(r: FitResult, f: FitTool): FitSummary {
  const { labels } = r.grill.mesh, share = [0, 0, 0, 0, 0], inside: number[] = []
  let total = 0, smallest = Infinity, overlap = 0, wallMin = Infinity, thinArea = 0
  for (let v = 0; v < labels.length; v++) {
    const d = r.clearance[v]
    overlap = Math.max(overlap, -d)
    if (labels[v] === INNER) {
      share[clearanceCode(d, f)] += r.area[v]; total += r.area[v]; smallest = Math.min(smallest, d); inside.push(v)
    } else if (!labels[v] && !r.edge[v]) {
      wallMin = Math.min(wallMin, r.wall[v])
      if (r.wall[v] < f.wall) thinArea += r.area[v]
    }
  }
  const d = Float32Array.from(inside, (v) => r.clearance[v]).sort()
  let grip = 0, gripAt = 0, clear = 0
  const n = labels.length
  for (let i = 0; i < r.lifts.length; i++) {
    let row = 0
    for (let v = i * n; v < (i + 1) * n; v++) if (r.depth[v] > row) row = r.depth[v]
    if (row * r.unit > TOUCH) clear = r.lifts[Math.min(i + 1, r.lifts.length - 1)]
    if (row > grip) { grip = row; gripAt = r.lifts[i] }
  }
  return { share: share.map((x) => x / (total || 1)), smallest, typical: d[d.length >> 1] ?? 0, overlap: overlap > TOUCH ? overlap : 0, wallMin, thinArea,
    grip: grip * r.unit, gripAt, clear }
}

/** World matrix that takes the grill off by `lift` mm. */
export function liftMatrix(r: FitResult, lift: number) {
  return new Matrix4().makeTranslation(r.direction[0] * lift, r.direction[1] * lift, r.direction[2] * lift)
}

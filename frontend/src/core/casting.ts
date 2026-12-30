/** From design to metal: weight, checks before casting, and the enlarged pattern for the printer. */
import { Matrix4 } from 'three'
import { runOp } from './api'
import { centred, encode, job, make, uniqueName, patch, worldBox, type MeshObject } from './actions'
import { axisOf, gemGeometry, seatRadius } from './gems'
import { GEMSTONES } from './materials'
import type { MeshData } from './meshData'
import { createMesh } from './meshFactory'
import { directionOf, tiltOf } from './regions'
import { activeMesh, commit, get, objectById, set, toast, type SceneObject } from './store'
import { measure } from './topology'

// ---- alloys ----------------------------------------------------------------------------------------
/** Density in g/cm³. Every alloy maker mixes a little differently, so the values can be changed. */
export interface Alloy { id: string; name: string; density: number; own?: boolean }
export const ALLOYS: Alloy[] = [
  { id: 'sterling', name: 'Sterling silver 925', density: 10.36 }, { id: 'fine', name: 'Fine silver 999', density: 10.49 },
  { id: 'y10', name: '10K yellow gold', density: 11.57 }, { id: 'y14', name: '14K yellow gold', density: 13.07 }, { id: 'y18', name: '18K yellow gold', density: 15.58 },
  { id: 'w14', name: '14K white gold', density: 12.61 }, { id: 'w18', name: '18K white gold', density: 15.8 }, { id: 'r14', name: '14K rose gold', density: 13.2 },
  { id: 'pt', name: 'Platinum 950', density: 20.1 }, { id: 'brass', name: 'Brass (test casting)', density: 8.5 },
]
export interface CastingTool {
  alloy: string; alloys: Alloy[]
  /** metal for sprue and button, % of the piece */ extra: number
  resin: number
  wall: number; feature: number; gap: number
  /** build direction, tilted from the biting edge up */ tilt_front: number; tilt_side: number; upside: boolean
  angle: number; plate: [number, number, number]
  show: 'problems' | 'support' | 'none'
  /** % that the casting comes out smaller, % that the printer does per axis, mm that polishing takes off */
  cast: number; print: [number, number, number]; polish: number
}
export const DEFAULT_CASTING: CastingTool = {
  alloy: 'y14', alloys: ALLOYS, extra: 30, resin: 1.12, wall: 0.5, feature: 0.3, gap: 0.25, tilt_front: 0, tilt_side: 0, upside: false, angle: 45,
  plate: [120, 68, 150], show: 'problems', cast: 0, print: [0, 0, 0], polish: 0,
}
const KEY = 'gcad.workshop'
/** Alloys, limits and corrections belong to the workshop, so they stay for the next project. */
export function loadWorkshop(): CastingTool {
  try { return { ...DEFAULT_CASTING, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return DEFAULT_CASTING }
}
export function setCasting(v: Partial<CastingTool>) {
  set((s) => ({ casting: { ...s.casting, ...v } }))
  try { localStorage.setItem(KEY, JSON.stringify(get().casting)) } catch { /* private mode */ }
}
export const alloyOf = (t = get().casting) => t.alloys.find((a) => a.id === t.alloy) ?? t.alloys[0]
export const setDensity = (density: number) => setCasting({ alloys: get().casting.alloys.map((a) => (a.id === get().casting.alloy ? { ...a, density } : a)) })
export function addAlloy(name: string, density: number) {
  const id = `own-${Date.now()}`
  setCasting({ alloys: [...get().casting.alloys, { id, name: name.trim(), density, own: true }], alloy: id })
}
export const removeAlloy = (id: string) => setCasting({ alloys: get().casting.alloys.filter((a) => a.id !== id), alloy: DEFAULT_CASTING.alloy })

// ---- weight ----------------------------------------------------------------------------------------
export const GRAMS_PER_DWT = 1.55517384, GRAMS_PER_OZT = 31.1034768
export const grams = (mm3: number, density: number) => (mm3 / 1000) * density
const solids = new WeakMap<MeshData, { shape: number; volume: number; open: boolean }>()
export function solidOf(m: MeshData) {
  let x = solids.get(m)
  if (!x || x.shape !== m.shapeVersion) solids.set(m, (x = { shape: m.shapeVersion, volume: measure(m.positions, m.index).volume, open: m.border.includes(1) }))
  return x
}
export interface Weight { objects: MeshObject[]; open: MeshObject[]; volume: number; grams: number; overlap: boolean }
/** Weight of the selected solids. Scans and open surfaces have none. */
export function weightOf(objects: MeshObject[], density: number): Weight {
  const closed = objects.filter((o) => !solidOf(o.mesh).open && solidOf(o.mesh).volume > 0), volume = closed.reduce((a, o) => a + solidOf(o.mesh).volume, 0)
  const boxes = closed.map((o) => worldBox([o]))
  const overlap = boxes.some((a, i) => boxes.some((b, j) => j > i && [0, 1, 2].every((k) => a.min.getComponent(k) < b.max.getComponent(k) && b.min.getComponent(k) < a.max.getComponent(k))))
  return { objects: closed, open: objects.filter((o) => !closed.includes(o)), volume, grams: grams(volume, density), overlap }
}
/** Carats of all stones, from the volume of the chosen proportions. */
export function stoneWeight(o: SceneObject | null) {
  const st = o?.setting
  if (!st?.stones.length) return null
  const g = gemGeometry(st.done?.gem ?? get().gem, 2), p = g.getAttribute('position').array as Float32Array
  const unit = measure(p, Uint32Array.from({ length: p.length / 3 }, (_, i) => i)).volume
  g.dispose()
  const mm3 = unit * st.stones.reduce((a, s) => a + s.d ** 3, 0)
  return { count: st.stones.length, carats: grams(mm3, GEMSTONES[get().gemstone].gravity) * 5 }
}

// ---- check -----------------------------------------------------------------------------------------
export interface Spot { code: number; at: [number, number, number]; area: number; size: number | null }
export interface CastingReport {
  spots: Spot[]; wall_min: number | null; area: { wall: number; feature: number; gap: number }; crossings: number; nonmanifold: number; pieces: number; hollows: number[]
  volume: number
  print: { size: [number, number, number]; area: number; inner_area: number; islands: [number, number, number][]; island_count: number }
}
export interface CastingResult {
  id: string; mesh: MeshData; shape: number; matrix: string; limits: Pick<CastingTool, 'wall' | 'feature' | 'gap'>; up: number[]; angle: number
  report: CastingReport; codes: Uint8Array; hanging: Uint8Array
}
export const buildDirection = (t = get().casting) => directionOf(t.tilt_front, t.tilt_side).map((x) => (t.upside ? -x : x))
/** The last check, as long as the object has not changed. */
export function currentCasting(o = activeMesh()): CastingResult | null {
  const r = get().castResult
  return r && o && r.id === o.id && r.mesh === o.mesh && r.shape === o.mesh.shapeVersion && r.matrix === o.matrix.join() ? r : null
}
/** What was asked for is no longer what the panel says. */
export const castingStale = (r: CastingResult, t = get().casting) => r.limits.wall !== t.wall || r.limits.feature !== t.feature || r.limits.gap !== t.gap ||
  r.angle !== t.angle || buildDirection(t).some((x, i) => Math.abs(x - r.up[i]) > 1e-6)

export async function checkCasting() {
  const o = activeMesh()
  if (!o) return toast('info', 'Click the grill first.')
  const t = get().casting, e = encode([o]), up = buildDirection(t), st = o.setting
  if (st?.done && st.stones.length) e.arrays.seats = new Float32Array(st.stones.flatMap((s) => [...s.p, ...axisOf(s).toArray(), seatRadius(s.d, st.done!.seat)]))
  const r = await job('Checking for casting', (c) => runOp<CastingReport>('casting_check', { ...e.meta,
    params: { wall: t.wall, feature: t.feature, gap: t.gap, angle: t.angle, up, seat_floor: st?.done?.seat.floor ?? t.wall } }, e.arrays, c), [o])
  if (!r) return
  set({ castResult: { id: o.id, mesh: o.mesh, shape: o.mesh.shapeVersion, matrix: o.matrix.join(), limits: { wall: t.wall, feature: t.feature, gap: t.gap }, up, angle: t.angle,
    report: r.meta, codes: r.arrays.codes as Uint8Array, hanging: r.arrays.hanging as Uint8Array } })
  if (get().casting.show === 'none') setCasting({ show: 'problems' })
}
export async function bestPrintDirection() {
  const o = activeMesh()
  if (!o) return
  const e = encode([o])
  const r = await job('Finding a build direction', (c) => runOp<{ up: number[] }>('print_direction', { ...e.meta, params: { angle: get().casting.angle } }, e.arrays, c), [o])
  if (!r) return
  const upside = r.meta.up[1] < 0, tilt = tiltOf(r.meta.up.map((x) => (upside ? -x : x)))
  setCasting({ upside, tilt_front: Math.max(-85, Math.min(85, Math.round(tilt.front))), tilt_side: Math.max(-85, Math.min(85, Math.round(tilt.side))) })
}

export const CASTING_COLORS: [number, number, number, number, number][] = [
  [1, 0.92, 0.2, 0.17, 1], [2, 0.96, 0.55, 0.12, 1], [3, 0.5, 0.36, 0.95, 1], [4, 0.27, 0.5, 0.95, 0.85],
]
export function castingTint(r: CastingResult, show: CastingTool['show']): Uint8Array | null {
  return show === 'none' ? null : show === 'support' ? r.hanging.map((x) => (x ? 4 : 0)) : r.codes
}

// ---- pattern ---------------------------------------------------------------------------------------
export interface Pattern { from: string; name: string; cast: number; print: [number, number, number]; polish: number; volume: number }
export async function makePattern() {
  const o = activeMesh()
  if (!o) return toast('info', 'Click the grill first.')
  if (o.pattern) return toast('info', `'${o.name}' is already enlarged. Select the design it was made from.`)
  const st = o.setting
  if (st && !st.done && st.stones.length + st.prongs.length + st.items.length) return toast('info', 'The stones, prongs and text are only a layout so far. Use Build into the metal first.')
  const { cast, print, polish } = get().casting, e = encode([o])
  const r = await job('Making the pattern', async (c) => {
    const x = await runOp<{ factors: number[]; volume: number; volume_before: number; crossings: number; polish_moved: number }>('compensate', { ...e.meta, params: { cast, print, polish } }, e.arrays, c)
    const [p, at] = centred(x.arrays.v0 as Float32Array)
    return { ...x.meta, mesh: await createMesh(p, x.arrays.f0 as Uint32Array, undefined, x.arrays.labels0 as Uint8Array | undefined), at }
  }, [o])
  if (!r) return
  const old = get().objects.find((x) => x.pattern?.from === o.id && x.mesh?.version === 0 && !x.locked)
  const made = make({ name: old?.name ?? uniqueName(`${o.name} pattern`), mesh: r.mesh, matrix: new Matrix4().setPosition(r.at).toArray(), material: 'wax', parent: o.parent,
    regions: o.regions?.kind === 'shell' ? { ...o.regions, report: null, settings: null } : null,
    pattern: { from: o.id, name: o.name, cast, print, polish, volume: r.volume_before } })
  commit('Make the pattern', (list) => [...patch([o.id], { visible: false })(list.filter((x) => x.id !== old?.id)), made], [made.id])
  if (r.crossings) toast('error', `${r.crossings} triangles of the pattern cross each other. Use a smaller polishing allowance, or repair the pattern.`)
  else toast('ok', `'${made.name}' is ready to export and print. Your design is kept, hidden.`)
}
/** Error in percent from an ordered and a measured size. */
export const errorPercent = (ordered: number, measured: number) => (1 - measured / ordered) * 100

// ---- casting sheet -----------------------------------------------------------------------------------
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** One page for the caster: what it is, metal, stones, corrections and the result of the checks. */
export function castingSheet(o: MeshObject, picture: string | null, date = new Date()) {
  const s = get(), t = s.casting, a = alloyOf(t), source = o.pattern ? objectById(o.pattern.from) : o, design = source?.mesh ? source as MeshObject : null
  const volume = o.pattern?.volume ?? solidOf(o.mesh).volume, w = grams(volume, a.density), b = worldBox([o]), stones = stoneWeight(design), check = currentCasting(o)
  const mm = (x: number, d = 2) => x.toFixed(d), rows: [string, string][] = [
    ['Metal', `${a.name}, ${mm(a.density)} g/cm³`], ['Weight of the piece', `${mm(w)} g  (${mm(w / GRAMS_PER_DWT)} dwt)`],
    ['With sprue and button', `${mm(w * (1 + t.extra / 100))} g  (${t.extra} % extra)`],
    ['Volume of the design', `${mm(volume, 1)} mm³`], ['Size of this file', `${mm(b.size.x)} × ${mm(b.size.y)} × ${mm(b.size.z)} mm`],
  ]
  if (stones) {
    const by = new Map<string, number>()
    for (const x of design!.setting!.stones) by.set(mm(x.d), (by.get(mm(x.d)) ?? 0) + 1)
    rows.push([`Stones (${GEMSTONES[s.gemstone].label})`, `${[...by].sort().map(([d, n]) => `${n} × ${d} mm`).join(', ')}, about ${mm(stones.carats)} ct`])
  }
  rows.push(['Corrections in this file', o.pattern ? `${o.pattern.cast} % casting shrinkage, ${o.pattern.print.join(' / ')} % printer (X / Y / Z), ${mm(o.pattern.polish)} mm for polishing` : 'none: this is the finished size'])
  if (check) {
    const r = check.report, n = (code: number) => r.spots.filter((x) => x.code === code).length
    rows.push(['Checked', `wall under ${mm(check.limits.wall)} mm: ${n(1) || 'none'}, details under ${mm(check.limits.feature)} mm: ${n(2) || 'none'}, gaps under ${mm(check.limits.gap)} mm: ${n(3) || 'none'}, pieces: ${r.pieces}`])
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(o.name)} casting sheet</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1c1c1c}
h1{font-size:24px;margin:0}p{color:#555}img{width:100%;margin:18px 0;border-radius:6px}table{width:100%;border-collapse:collapse}td{padding:8px 0;border-top:1px solid #ddd;vertical-align:top}td:first-child{width:36%;color:#555}</style>
<h1>${esc(o.name)}</h1><p>${s.projectName ? `${esc(s.projectName)}, ` : ''}${date.toLocaleDateString()}</p>${picture ? `<img alt="" src="${picture}">` : ''}
<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<p>Calculated from the 3D model. The caster's own shrinkage and minimum sizes apply.</p></html>`
}

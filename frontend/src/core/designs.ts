/** Custom tooth faces: open faces, windows, bars, textures and fangs. The design is kept as numbers and the metal is made from it. */
import { Matrix4, Vector3 } from 'three'
import { runOp } from './api'
import { encode, job, make, meshAt, newId, patch, uniqueName, type MeshObject } from './actions'
import { footing, placeBeads, seatRadius, type V3 } from './gems'
import { metal, scanOf, setStoneTool, fillStones } from './jewelry'
import { labelSpots, toothName, type Regions } from './regions'
import { activeMesh, commit, get, objectById, set, toast, type SceneObject } from './store'

export type Face = 'plain' | 'open' | 'shape' | 'bars' | 'texture'
export type WindowShape = 'oval' | 'round' | 'heart' | 'star' | 'diamond' | 'cross' | 'drop'
export type Texture = 'diamond' | 'hammered' | 'nugget' | 'fluted'
export interface ToothDesign {
  face: Face
  /** metal around the opening, radius of its corners, radius of its rounded edge */ frame: number; corner: number; soft: number
  shape: WindowShape; /** percent of the largest that fits */ size: number; turn: number; dx: number; dy: number
  bars: number; bar: number; angle: number; cross: boolean
  texture: Texture; depth: number; scale: number; /** plain metal around the texture */ rim: number
  /** mm that the biting edge is drawn out to a point */ fang: number; sharp: number
}
export const PLAIN: ToothDesign = { face: 'plain', frame: 1.2, corner: 1, soft: 0.15, shape: 'heart', size: 100, turn: 0, dx: 0, dy: 0, bars: 2, bar: 0.8, angle: 0, cross: false,
  texture: 'diamond', depth: 0.25, scale: 1.2, rim: 0.3, fang: 0, sharp: 1.3 }
export const LOOKS: { id: string; label: string; hint: string; v: Partial<ToothDesign> }[] = [
  { id: 'plain', label: 'Plain', hint: 'The smooth cap', v: { face: 'plain' } },
  { id: 'open', label: 'Open face', hint: 'A metal frame around the tooth, the front stays open', v: { face: 'open' } },
  { id: 'bars', label: 'Bars', hint: 'An open face with upright bars', v: { face: 'bars', cross: false, angle: 0, bars: 2 } },
  { id: 'lattice', label: 'Lattice', hint: 'An open face with crossing bars', v: { face: 'bars', cross: true, angle: 45, bars: 2, bar: 0.6 } },
  ...(['heart', 'star', 'diamond', 'cross', 'drop', 'oval'] as const).map((shape) => ({ id: shape, label: shape[0].toUpperCase() + shape.slice(1), hint: `A window shaped like ${shape === 'oval' ? 'an oval' : `a ${shape}`}`, v: { face: 'shape' as const, shape } })),
  { id: 'cutdiamond', label: 'Diamond cut', hint: 'Crossing V cuts that sparkle', v: { face: 'texture', texture: 'diamond', depth: 0.25, scale: 1.2 } },
  { id: 'nugget', label: 'Nugget', hint: 'Lumps like natural gold', v: { face: 'texture', texture: 'nugget', depth: 0.35, scale: 1.5 } },
  { id: 'hammered', label: 'Hammered', hint: 'Shallow round dents', v: { face: 'texture', texture: 'hammered', depth: 0.15, scale: 1.6 } },
  { id: 'fluted', label: 'Fluted', hint: 'Round ribs from the gum to the edge', v: { face: 'texture', texture: 'fluted', depth: 0.25, scale: 1 } },
]
export const lookOf = (d: ToothDesign) => LOOKS.find((l) => (l.v.face === d.face && (d.face === 'bars' ? l.v.cross === d.cross : d.face === 'shape' ? l.v.shape === d.shape : d.face === 'texture' ? l.v.texture === d.texture : true)))?.id ?? 'plain'
const isPlain = (d: ToothDesign) => d.face === 'plain' && d.fang <= 0

/** What a designed grill was made from. */
export interface GrillDesign { from: string; teeth: Record<string, ToothDesign>; /** points on the fronts, for metal without a scan */ spots: Record<string, V3>; report: ToothReport[] }
export interface ToothReport { key: number; face: Face; fang: number; longer?: number; open_mm2?: number; frame?: number; deepest?: number; limited?: boolean }
export interface DesignTool { of: string | null; picked: number[]; teeth: Record<string, ToothDesign>; spots: Record<string, V3> }
export const NO_DESIGN: DesignTool = { of: null, picked: [], teeth: {}, spots: {} }

/** The grill a design starts from: the plain one, also while its designed copy is chosen. */
export function plainOf(o: SceneObject | null): MeshObject | null {
  const p = o?.design ? objectById(o.design.from) : o
  return p?.mesh && p.regions?.kind !== 'teeth' && !p.setting?.done && !p.pattern ? (p as MeshObject) : null
}
export function teethUnder(o: MeshObject | null): { key: number; name: string }[] {
  const scan = scanOf(o), { designTool: t, teeth } = get()
  if (!o) return []
  if (scan?.regions?.kind !== 'teeth') return Object.keys(t.of === o.id ? t.spots : {}).map((k) => ({ key: Number(k), name: k }))
  const covered = o.regions?.kind === 'shell' ? o.regions.covered : undefined, x = new Map(labelSpots(scan.mesh).map((s) => [s.label, new Vector3(...s.center).applyMatrix4(new Matrix4().fromArray(scan.matrix)).x]))
  return scan.regions.teeth.filter((q) => !covered || covered.includes(q.label)).sort((a, b) => (x.get(a.label) ?? 0) - (x.get(b.label) ?? 0)).map((q) => ({ key: q.label, name: toothName(q.fdi, teeth.numbering) }))
}
/** Start from the design of the chosen grill, or from nothing. */
export function loadDesign(o: SceneObject | null) {
  const plain = plainOf(o), t = get().designTool
  if (!plain || t.of === plain.id) return
  const old = o?.design ?? get().objects.find((x) => x.design?.from === plain.id)?.design
  set({ designTool: { of: plain.id, teeth: old?.teeth ?? {}, spots: old?.spots ?? {}, picked: [] } })
  set((s) => ({ designTool: { ...s.designTool, picked: teethUnder(plain).map((x) => x.key) } }))
}
export const changeDesign = (v: Partial<ToothDesign>) => set((s) => {
  const t = s.designTool, teeth = { ...t.teeth }
  for (const k of t.picked) teeth[k] = { ...(teeth[k] ?? PLAIN), ...v }
  return { designTool: { ...t, teeth } }
})
export const pickTeeth = (picked: number[]) => set((s) => ({ designTool: { ...s.designTool, picked } }))
/** Frame that carries one row of stones: metal on both sides of the seat, and the rounded edge. */
export function frameForStones(d: number) { const { seat } = get(); return Math.ceil((2 * seatRadius(d, seat) + 2 * Math.max(seat.floor, 0.2) + 0.25) * 20) / 20 }

/** Tooth of the scan at a point in space. */
function toothAt(scan: MeshObject, p: Vector3): number {
  const q = p.clone().applyMatrix4(new Matrix4().fromArray(scan.matrix).invert()), hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  scan.mesh.bvh.closestPointToPoint(q, hit)
  const l = scan.mesh.labels[scan.mesh.index[hit.faceIndex * 3]]
  if (l) return l
  return labelSpots(scan.mesh).map((s) => ({ l: s.label, d: new Vector3(...s.center).distanceTo(q) })).sort((a, b) => a.d - b.d)[0]?.l ?? 0
}
/** A click on the grill picks the tooth below; without a scan it marks the front of a new tooth. */
export function clickDesign(o: SceneObject, world: Vector3, many: boolean) {
  const plain = plainOf(o)
  if (!plain) { metal(o); return }
  loadDesign(o)
  const t = get().designTool, scan = scanOf(plain)
  let key = scan ? toothAt(scan, world) : 0
  if (!scan) {
    const p = world.clone().applyMatrix4(new Matrix4().fromArray(plain.matrix).invert())
    const near = Object.entries(t.spots).map(([k, s]) => ({ k: Number(k), d: new Vector3(...s).distanceTo(p) })).sort((a, b) => a.d - b.d)[0]
    if (near && near.d < 2.5) key = near.k
    else {
      key = Math.max(0, ...Object.keys(t.spots).map(Number)) + 1
      set({ designTool: { ...t, spots: { ...t.spots, [key]: p.toArray() }, picked: many ? [...t.picked, key] : [key] } })
      return
    }
  }
  if (!teethUnder(plain).some((x) => x.key === key)) return
  pickTeeth(many ? (t.picked.includes(key) ? t.picked.filter((k) => k !== key) : [...t.picked, key]) : [key])
}

export async function applyDesign() {
  const o = activeMesh(), plain = plainOf(o)
  if (!o || !plain) return toast('info', o?.design ? 'The grill this design was made from was deleted. Undo can bring it back.' : 'Click the grill first.')
  const t = get().designTool, scan = scanOf(plain), known = teethUnder(plain), teeth = known.filter((x) => t.teeth[x.key] && !isPlain(t.teeth[x.key]))
  if (!teeth.length) return toast('info', 'Every tooth is plain. Pick teeth and choose a look for them first.')
  const upper = scan?.regions?.kind === 'teeth' && scan.regions.arch === 'upper'
  const params = { floor: get().seat.floor, teeth: teeth.map((x) => ({ ...t.teeth[x.key], key: x.key, name: x.name, spot: scan ? undefined : t.spots[x.key],
    // scans stand with the biting edge up, so on an upper arch pictures are turned to be upright in the mouth
    turn: t.teeth[x.key].turn + (upper ? 180 : 0), dx: t.teeth[x.key].dx * (upper ? -1 : 1), dy: t.teeth[x.key].dy * (upper ? -1 : 1) })) }
  const e = encode(scan ? [plain, scan] : [plain])
  const r = await job('Making the design', async (c) => {
    const x = await runOp<{ teeth: ToothReport[]; pieces: number; pieces_before: number; watertight: boolean; volume: number }>('tooth_designs', { ...e.meta, params }, e.arrays, c)
    c.onProgress(1, 'Preparing the view')
    return { ...x.meta, mesh: await meshAt(x.arrays, 0) }
  }, [plain])
  if (!r) return
  const s = get(), old = o.design ? o : s.objects.find((x) => x.design?.from === plain.id && x.mesh && !x.locked) ?? null, layout = (old ?? plain).setting
  const g = plain.regions, regions: Regions | null = g?.kind === 'shell' ? { ...g, report: g.report && { ...g.report, wall_min: undefined, wall_typical: undefined, volume_mm3: r.volume, pieces: r.pieces } } : null
  // stones stay on teeth whose design did not change, and where the metal below them is still the same
  const was = o.design?.teeth ?? old?.design?.teeth ?? {}, changed = new Set(known.filter((x) => JSON.stringify(was[x.key] ?? PLAIN) !== JSON.stringify(t.teeth[x.key] ?? PLAIN)).map((x) => x.key))
  let setting = null, lost = 0
  if (layout && !layout.done) {
    const same = <T extends { p: V3; n: V3; d: number }>(x: T) => {
      const p = new Vector3(...x.p), n = new Vector3(...x.n), f = footing(r.mesh, p, x.d / 2, n)
      return f.p.distanceTo(p) < 0.03 && f.n.dot(n) > 0.985 && f.bend < 40
    }
    const world = new Matrix4().fromArray(plain.matrix), stays = <T extends { p: V3; n: V3; d: number }>(x: T) => same(x) && !(scan && changed.has(toothAt(scan, new Vector3(...x.p).applyMatrix4(world))))
    const stones = layout.stones.filter(stays), prongs = layout.prongs.filter((x) => !x.auto && stays(x))
    lost = layout.stones.length - stones.length
    setting = { ...layout, stones, prongs: s.beads.auto ? [...prongs, ...placeBeads(r.mesh, stones, s.seat, s.beads, newId)] : layout.prongs.filter(stays) }
  }
  const design: GrillDesign = { from: plain.id, teeth: t.teeth, spots: t.spots, report: r.teeth }
  const made = make({ name: old?.name ?? uniqueName(`${plain.name} design`), mesh: r.mesh, matrix: plain.matrix, material: plain.material, finish: plain.finish, regions, parent: plain.parent, setting, design })
  commit('Tooth design', (list) => [...patch([plain.id], { visible: false })(list.filter((x) => x.id !== old?.id)), made], [made.id])
  const names = (f: (x: ToothReport) => boolean) => r.teeth.filter(f).map((x) => known.find((k) => k.key === x.key)?.name).join(', ')
  const thin = names((x) => !!x.limited)
  if (!r.watertight || r.pieces > r.pieces_before) toast('error', `The grill now has ${r.pieces} separate pieces. Make the frames wider, or undo.`)
  else toast('ok', `'${made.name}' is made and '${plain.name}' is kept, hidden.${lost ? ` ${lost} stones stood on the changed teeth and were left out.` : ''}${thin ? ` The texture on ${thin} is shallower than asked, to leave ${s.seat.floor.toFixed(2)} mm of wall.` : ''}`)
}
export function backToPlain() {
  const o = activeMesh(), plain = plainOf(o)
  if (!o?.design || !plain) return
  commit('Back to the plain grill', (list) => patch([plain.id], { visible: true })(patch([o.id], { visible: false })(list)), [plain.id])
}
/** Fill what is left of the front with stones. */
export async function fillFrames() { setStoneTool({ area: 'teeth' }); set({ mode: 'stones' }); await fillStones() }

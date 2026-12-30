/**
 * Shells made in another program, such as Nomad Sculpt. The app makes one clean solid of them, finds the side that
 * faces the teeth, and keeps a hidden light copy of the outside on which every tooth has its number: the guide.
 * It does for stones, the chart and designs what a scan does for grills that were built here.
 */
import { Matrix4 } from 'three'
import { centred, encode, isBusy, job, lockedCheck, make, meshAt, newId, uniqueName, type MeshObject } from './actions'
import { runOp } from './api'
import { applyMatrix } from './meshData'
import type { Regions } from './regions'
import { commit, get, objectById, set, toast, type SceneObject } from './store'
import type { Arrays } from './protocol'

interface Found { matrix: number[]; log: string[]; teeth: { label: number; width: number }[]; watertight: boolean; pieces: number; volume: number; wall: number | null; inside: number }

export const guideOf = (o: SceneObject | null) => {
  const g = o?.regions?.kind === 'shell' && o.regions.guide ? objectById(o.regions.guide.id) : null
  return g?.mesh && g.regions?.kind === 'teeth' ? (g as MeshObject) : null
}
/** The guide where the shell stands now, whatever was done to the shell since. */
export function placedGuide(o: SceneObject): MeshObject | null {
  const g = guideOf(o)
  if (!g || o.regions?.kind !== 'shell') return null
  return { ...g, matrix: new Matrix4().fromArray(o.matrix).multiply(new Matrix4().fromArray(o.regions.guide!.to)).toArray() }
}
export const shellOf = (guide: SceneObject | null) => get().objects.find((o) => guide && o.regions?.kind === 'shell' && o.regions.guide?.id === guide.id) ?? null

const words = (r: Found) => {
  const n = r.teeth.length, out = [`${n} ${n > 1 ? 'teeth' : 'tooth'} found.`]
  if (r.log.length) out.push(`Cleaned up: ${r.log.join('; ')}.`)
  if (r.pieces > 1) out.push(`It is made of ${r.pieces} separate pieces.`)
  if (r.inside < 0.1) out.push('No room for the teeth was found inside: this looks like a solid block. Cut the scan out of it with Boolean before casting.')
  else if (r.wall !== null) out.push(`The wall is mostly ${r.wall.toFixed(2)} mm thick.`)
  return out.join(' ')
}

/** Everything a new shell needs, as two objects. positions are in millimetres. */
export async function shellObjects(v: Float32Array, f: Uint32Array, name: string, turn: boolean, place: Matrix4 | null, look: Partial<SceneObject>, ctx: Parameters<typeof runOp>[3]) {
  const { meta, arrays } = await runOp<Found>('own_shell', { objects: [{ name, matrix: (place ?? new Matrix4()).toArray() }], params: { turn, skin: get().shell.thickness } }, { v0: v, f0: f }, ctx)
  const full = new Matrix4().fromArray(meta.matrix).multiply(place ?? new Matrix4())
  // the turn goes into the points, so that the object's own axes are those of the mouth
  const [p, c] = centred(applyMatrix(full, arrays.v0 as Float32Array))
  const at = new Matrix4().makeTranslation(c.x, c.y, c.z)
  const guide = applyMatrix(at.clone().invert().multiply(full), arrays.v1 as Float32Array)
  const objects = await pair(name, { ...arrays, v0: p, v1: guide }, meta, at.toArray(), look)
  return { objects, meta, placement: full, middle: c }
}

async function pair(name: string, a: Arrays, r: Found, matrix: number[], look: Partial<SceneObject>): Promise<SceneObject[]> {
  const id = newId(), all = get().objects
  const regions: Regions = { kind: 'shell', locked: true, report: null, settings: null, source: '', direction: [0, 1, 0], guide: { id, to: new Matrix4().toArray() } }
  const shell = make({ name, ...look, mesh: await meshAt(a, 0), matrix, regions })
  const guide = make({ id, name: uniqueName(`${name} teeth`, all), mesh: await meshAt(a, 1), matrix, visible: false, material: 'stone', parent: look.parent ?? null,
    regions: { kind: 'teeth', arch: 'upper', guide: true, teeth: r.teeth.map((t) => ({ label: t.label, fdi: 0 })) } })
  return [shell, guide]
}
export const tellShell = (r: Found) => toast(r.inside < 0.1 ? 'info' : 'ok', words(r))

/** Turn a mesh that is already in the scene into a shell with teeth, or find its teeth again. */
export async function findShellTeeth(o: MeshObject, count: number | null = null) {
  if (isBusy() || lockedCheck([o])) return
  if (o.setting?.done || o.design) return toast('info', 'Go back to the plain shell first.')
  const known = o.regions?.kind === 'shell', old = guideOf(o), e = encode([o])
  const r = await job('Finding the teeth', async (c) => {
    const x = await runOp<Found>('own_shell', { ...e.meta, params: { keep: known && o.mesh.hasLabels, count, skin: get().shell.thickness } }, e.arrays, c)
    c.onProgress(1, 'Preparing the view')
    return { ...x.meta, objects: await pair(o.name, x.arrays, x.meta, o.matrix, {}) }
  }, [o])
  if (!r) return
  const [shell, made] = r.objects, regions: Regions = known ? { ...(o.regions as Extract<Regions, { kind: 'shell' }>), guide: { id: made.id, to: new Matrix4().toArray() } } : shell.regions!
  const guide = { ...made, name: old?.name ?? made.name, parent: o.parent }
  commit('Find the teeth of a shell', (all) => [...all.filter((x) => x.id !== old?.id).map((x) => (x.id === o.id ? { ...x, regions, mesh: known && o.mesh.hasLabels ? o.mesh : shell.mesh } : x)), guide], [o.id])
  set((s) => ({ chart: null, designTool: { ...s.designTool, of: null } }))
  tellShell(r)
}

/** Show the guide in place of the shell, to paint and split its teeth, and back. */
export function editGuide(o: SceneObject) {
  const g = placedGuide(o)
  if (!g) return
  commit('Correct the teeth', (all) => all.map((x) => (x.id === g.id ? { ...g, visible: true } : x.id === o.id ? { ...x, visible: false } : x)), [g.id])
}
export function backToShell(guide: SceneObject) {
  const o = shellOf(guide)
  if (!o) return
  set({ chart: null })
  commit('Back to the shell', (all) => all.map((x) => (x.id === guide.id ? { ...x, visible: false } : x.id === o.id ? { ...x, visible: true } : x)), [o.id])
}

/** The regions of an object whose points were moved by m within the object. */
export function mapRegions(r: Regions | null, m: Matrix4): Regions | null {
  return r?.kind === 'shell' && r.guide ? { ...r, guide: { ...r.guide, to: m.clone().multiply(new Matrix4().fromArray(r.guide.to)).toArray() } } : r
}

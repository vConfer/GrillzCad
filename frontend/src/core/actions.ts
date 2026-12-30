/** Everything the user can do to the design. UI components and shortcuts call these. */
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import { Cancelled, OpError, runOp, type ExportReport, type MeshReport } from './api'
import { mapRegions, shellObjects, tellShell } from './ownShell'
import { mapSetting } from './gems'
import type { MaterialId } from './materials'
import { applyMatrix, type MeshData } from './meshData'
import { createMesh } from './meshFactory'
import { kernelFor } from '../sculpt/kernels'
import type { Arrays } from './protocol'
import type { Regions } from './regions'
import {
  activeMesh, commit, commitStroke, get, isLocked, isVisible, objectById, selectedMeshes, set, toast,
  type BooleanKind, type PendingImport, type SceneObject,
} from './store'

export type MeshObject = SceneObject & { mesh: MeshData }
export const newId = () => crypto.randomUUID()
export const IDENTITY = new Matrix4().toArray()

export function uniqueName(base: string, objects = get().objects) {
  const taken = new Set(objects.map((o) => o.name))
  if (!taken.has(base)) return base
  const stem = base.replace(/ \d+$/, '')
  for (let i = 2; ; i++) if (!taken.has(`${stem} ${i}`)) return `${stem} ${i}`
}

export const make = (o: Partial<SceneObject> & { name: string }): SceneObject => ({
  id: newId(), type: 'mesh', parent: null, visible: true, locked: false, matrix: IDENTITY, material: 'clay', flat: false,
  mesh: null, regions: null, setting: null, finish: null, pattern: null, design: null, ...o,
})

/** The arrays are referenced, not copied: runOp packs them before it first waits. */
export function encode(objects: MeshObject[]): { meta: { objects: { name: string; matrix: number[] }[] }; arrays: Arrays } {
  const arrays: Arrays = {}
  objects.forEach((o, i) => {
    arrays[`v${i}`] = o.mesh.positions
    arrays[`f${i}`] = o.mesh.index
    if (o.mesh.hasLabels) arrays[`labels${i}`] = o.mesh.labels
  })
  return { meta: { objects: objects.map((o) => ({ name: o.name, matrix: o.matrix })) }, arrays }
}

let running = false
/** Run a job with progress and cancel in the status bar. Returns null when it failed or was cancelled. */
export async function job<T>(label: string, work: (o: {
  onProgress: (f: number, m: string) => void; signal: AbortSignal
}) => Promise<T>, involved: SceneObject[] = []): Promise<T | null> {
  if (running) { toast('info', 'Another operation is still running.'); return null }
  running = true
  const abort = new AbortController()
  set({ job: { label, progress: 0, message: 'Starting', cancel: () => abort.abort() } })
  try {
    return await work({
      signal: abort.signal,
      onProgress: (progress, message) => set((s) => (s.job ? { job: { ...s.job, progress, message } } : {})),
    })
  } catch (e) {
    if (e instanceof Cancelled) toast('info', `${label} cancelled. Nothing was changed.`)
    else {
      const culprit = e instanceof OpError && e.objectIndex !== null ? involved[e.objectIndex] : undefined
      const actions = e instanceof OpError && e.hint === 'repair' && culprit ? [
        { label: `Repair ${culprit.name}`, run: () => void repair({ fill_holes: true, fix_normals: true }, culprit.id) },
        { label: 'Voxel remesh', run: () => void meshTool('voxel_remesh', 'Voxel remesh', { voxel_mm: 0.2 }, culprit.id) },
      ] : undefined
      toast('error', e instanceof Error ? e.message : String(e), actions)
      if (!(e instanceof OpError)) console.error(e)
    }
    return null
  } finally {
    running = false
    set({ job: null })
  }
}
export const isBusy = () => running

export const meshAt = (arrays: Arrays, i: number, mask?: Float32Array) =>
  createMesh(arrays[`v${i}`] as Float32Array, arrays[`f${i}`] as Uint32Array, mask, arrays[`labels${i}`] as Uint8Array | undefined)

/** Move the vertices so that the object's origin is the centre of its bounding box. */
export function centred(positions: Float32Array): [Float32Array, Vector3] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3
    if (positions[i] < lo[k]) lo[k] = positions[i]
    if (positions[i] > hi[k]) hi[k] = positions[i]
  }
  const c = new Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)
  return [applyMatrix(new Matrix4().makeTranslation(-c.x, -c.y, -c.z), positions), c]
}

export function lockedCheck(objects: SceneObject[]) {
  const l = objects.find((o) => isLocked(get().objects, o))
  if (l) toast('info', `'${l.name}' is locked. Unlock it in the scene list first.`)
  return !!l
}

/** Tools that would shift the fitting surface of a grill, and with it the clearance. */
const movesInside = (op: string, p: Record<string, unknown>) =>
  op === 'offset' || (op === 'subdivide' && p.smooth === true) || op === 'edge_finish'
/** True, with a message, when one of the objects has a locked fitting surface. */
function fitCheck(objects: SceneObject[]) {
  const l = objects.find((o) => o.regions?.kind === 'shell' && o.regions.locked)
  if (l) toast('info', `This would change the fitting surface of '${l.name}', which is locked. Unlock it under Fit and wall first.`)
  return !!l
}

// ---- import -------------------------------------------------------------------
export async function importFile(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const data = new Uint8Array(await file.arrayBuffer())
  const r = await job(`Importing ${file.name}`, (o) => runOp<{ parts: MeshReport[] }>('import', { ext }, { file: data }, o))
  if (!r) return
  set({
    dialog: {
      kind: 'import', data: {
        file: file.name, ext, parts: r.meta.parts.map((report, i) => ({
          report, positions: r.arrays[`v${i}`] as Float32Array, index: r.arrays[`f${i}`] as Uint32Array,
        })),
      },
    },
  })
}

export interface ImportOptions {
  scale: number
  place: 'centre' | 'aligned' | 'keep'
  orient: boolean
  repair: boolean
  /** remove loose parts under 2 % of the main surface */
  debris: boolean
  material: MaterialId
  /** a grill made in another program, to be set with stones here */
  shell?: boolean
}

export async function finishImport(p: PendingImport, o: ImportOptions) {
  set({ dialog: null })
  let found: Parameters<typeof tellShell>[0] | null = null
  const done = await job(`Importing ${p.file}`, async (ctx) => {
    const scale = new Matrix4().makeScale(o.scale, o.scale, o.scale)
    let parts = p.parts.map((x) => ({ v: applyMatrix(scale, x.positions), f: x.index.slice() as Uint32Array }))
    if (o.shell) {
      // the pieces of a shell belong together: they become one solid
      const v = new Float32Array(parts.reduce((n, x) => n + x.v.length, 0)), f = new Uint32Array(parts.reduce((n, x) => n + x.f.length, 0))
      let nv = 0, nf = 0
      for (const x of parts) { v.set(x.v, nv); for (let i = 0; i < x.f.length; i++) f[nf + i] = x.f[i] + nv / 3; nv += x.v.length; nf += x.f.length }
      const old = o.place === 'aligned' && get().placement ? new Matrix4().fromArray(get().placement!) : null
      const r = await shellObjects(v, f, uniqueName(p.file.replace(/\.[^.]+$/, '')), o.orient && !old, old, { material: o.material }, ctx)
      if (o.place === 'centre') {
        const back = new Matrix4().makeTranslation(-r.middle.x, -r.middle.y, -r.middle.z)
        r.placement.premultiply(back)
        for (const x of r.objects) x.matrix = back.clone().multiply(new Matrix4().fromArray(x.matrix)).toArray()
      }
      if (!get().placement) set({ placement: r.placement.toArray() })
      found = r.meta
      return r.objects
    }
    if (o.repair || o.debris) {
      parts = await Promise.all(parts.map(async (x) => {
        const r = await runOp('repair', { objects: [{ name: p.file }], params: { min_part_percent: o.debris ? 2 : 0, fill_holes: o.repair, fix_normals: o.repair } }, { v0: x.v, f0: x.f }, ctx)
        return { v: r.arrays.v0 as Float32Array, f: r.arrays.f0 as Uint32Array }
      }))
    }
    // one placement for all parts of a file, so that they stay together
    const placement = new Matrix4()
    if (o.place === 'aligned' && get().placement) placement.fromArray(get().placement!)
    else if (o.place === 'centre' || o.orient) {
      const largest = parts.reduce((a, b) => (b.f.length > a.f.length ? b : a))
      if (o.orient) {
        const r = await runOp<{ matrix: number[] }>('auto_orient', { objects: [{ name: p.file }] }, { v0: largest.v, f0: largest.f }, ctx)
        placement.fromArray(r.meta.matrix)
      }
      if (o.place === 'centre') {
        const c = centred(applyMatrix(placement, largest.v))[1]
        placement.premultiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z))
      }
    }
    const stem = p.file.replace(/\.[^.]+$/, '')
    const out: SceneObject[] = []
    for (let i = 0; i < parts.length; i++) {
      // the rotation goes into the vertices, so the object's axes (symmetry, size) line up with the world
      const [v, c] = centred(applyMatrix(placement, parts[i].v))
      const matrix = new Matrix4().makeTranslation(c.x, c.y, c.z).toArray()
      out.push(make({
        name: uniqueName(parts.length > 1 ? p.parts[i].report.name || `${stem} ${i + 1}` : stem, [...get().objects, ...out]),
        mesh: await createMesh(v, parts[i].f), matrix, material: o.material,
      }))
    }
    if (!get().placement) set({ placement: placement.toArray() })
    return out
  })
  if (done) commit(`Import ${p.file}`, (all) => [...all, ...done], done.filter((x) => x.visible).map((x) => x.id))
  if (done && found) tellShell(found)
}

// ---- creating objects ---------------------------------------------------------
export async function addShape(params: Record<string, number | string>, label: string) {
  const r = await job(`Adding ${label.toLowerCase()}`, async (o) =>
    meshAt((await runOp('primitive', { params }, {}, o)).arrays, 0))
  if (!r) return
  const curved = params.kind === 'sphere'
  const o = make({ name: uniqueName(label), mesh: r, flat: !curved, material: 'wax' })
  commit(`Add ${label.toLowerCase()}`, (all) => [...all, o], [o.id])
  set({ mode: 'translate' })
}

export async function addSample() {
  const r = await job('Building the sample arch', async (o) => meshAt((await runOp('sample_arch', {}, {}, o)).arrays, 0))
  if (!r) return
  const o = make({ name: uniqueName('Sample arch'), mesh: r, material: 'stone' })
  commit('Add sample arch', (all) => [...all, o], [o.id])
}

// ---- object management ----------------------------------------------------------
export const patch = (ids: string[], p: Partial<SceneObject>) => (all: SceneObject[]) =>
  all.map((o) => (ids.includes(o.id) ? { ...o, ...p } : o))
export const update = (label: string, ids: string[], p: Partial<SceneObject>, merge = false) => commit(label, patch(ids, p), undefined, merge)

function withChildren(ids: string[]) {
  const all = get().objects, out = new Set(ids)
  for (let grew = true; grew;) {
    grew = false
    for (const o of all) if (o.parent && out.has(o.parent) && !out.has(o.id)) { out.add(o.id); grew = true }
  }
  return out
}

export function removeSelected() {
  const ids = withChildren(get().selection)
  if (!ids.size || lockedCheck(get().objects.filter((o) => ids.has(o.id)))) return
  commit(ids.size > 1 ? `Delete ${ids.size} objects` : 'Delete object', (all) => all.filter((o) => !ids.has(o.id)), [])
}

export async function duplicateSelected() {
  const src = selectedMeshes()
  if (!src.length) return
  const copies = await job('Duplicating', async () => {
    const out: SceneObject[] = []
    for (const o of src) {
      out.push({ ...o, id: newId(), locked: false, name: uniqueName(o.name, [...get().objects, ...out]),
        mesh: await createMesh(o.mesh.positions.slice(), o.mesh.index.slice(), o.mesh.mask.slice(), o.mesh.labels.slice()) })
    }
    return out
  })
  if (copies) commit('Duplicate', (all) => [...all, ...copies], copies.map((c) => c.id))
}

export function groupSelected() {
  const { selection, objects } = get()
  if (!selection.length) return
  const parents = new Set(selection.map((id) => objectById(id)?.parent ?? null))
  const g = make({ name: uniqueName('Group'), type: 'group', parent: parents.size === 1 ? [...parents][0] : null })
  const at = Math.min(...selection.map((id) => objects.findIndex((o) => o.id === id)))
  commit('Group', (all) => {
    const next = patch(selection, { parent: g.id })(all)
    next.splice(at, 0, g)
    return next
  }, [g.id])
}

export function ungroupSelected() {
  const groups = get().selection.map(objectById).filter((o): o is SceneObject => o?.type === 'group')
  if (!groups.length) return
  const up = new Map(groups.map((g) => [g.id, g.parent]))
  const children = get().objects.filter((o) => o.parent && up.has(o.parent)).map((o) => o.id)
  commit('Ungroup', (all) => all.filter((o) => !up.has(o.id))
    .map((o) => (o.parent && up.has(o.parent) ? { ...o, parent: up.get(o.parent)! } : o)), children)
}

export function toggleVisible(id: string) {
  const o = objectById(id)!
  update(o.visible ? 'Hide' : 'Show', [id], { visible: !o.visible })
}

/** Show only the selection; when that is already the case, show everything. */
export function isolateSelected() {
  const { objects } = get()
  const keep = new Set(selectedMeshes().map((o) => o.id))
  const meshes = objects.filter((o) => o.mesh)
  const isolated = keep.size > 0 && meshes.every((o) => isVisible(objects, o) === keep.has(o.id)) && keep.size < meshes.length
  if (!keep.size && meshes.every((o) => isVisible(objects, o))) return
  commit(isolated || !keep.size ? 'Show all' : 'Isolate', (all) => all.map((o) =>
    ({ ...o, visible: isolated || !keep.size || o.type === 'group' || keep.has(o.id) })))
}

// ---- transforms -----------------------------------------------------------------
const isRigid = (m: Matrix4) => {
  const x = new Vector3(), y = new Vector3(), z = new Vector3()
  m.extractBasis(x, y, z)
  return Math.abs(m.determinant() - 1) < 1e-6 && [x, y, z].every((v) => Math.abs(v.length() - 1) < 1e-6) &&
    Math.abs(x.dot(y)) < 1e-6 && Math.abs(y.dot(z)) < 1e-6 && Math.abs(x.dot(z)) < 1e-6
}

/** Split `full` into the object's rigid matrix (rotation taken from `old`) and a map to bake into the vertices. */
function bake(full: Matrix4, old: Matrix4): { rigid: Matrix4; local: Matrix4 } {
  const rigid = old.clone().setPosition(new Vector3().setFromMatrixPosition(full))
  return { rigid, local: rigid.clone().invert().multiply(full) }
}

/** Remove rounding drift from a rigid matrix. */
const cleaned = (m: Matrix4) => {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3()
  m.decompose(p, q, s)
  return new Matrix4().compose(p, q.normalize(), new Vector3(1, 1, 1))
}

/** Apply a world-space change to objects. Scaling is written into the vertices, so sizes stay true millimetres. */
export function transformObjects(label: string, ids: string[], delta: Matrix4) {
  const targets = ids.map(objectById).filter((o): o is MeshObject => !!o?.mesh)
  if (!targets.length || lockedCheck(targets) || !(delta.determinant() > 1e-9)) return
  if (!isRigid(delta) && fitCheck(targets)) return
  const next = new Map(targets.map((o) => {
    const old = new Matrix4().fromArray(o.matrix), full = delta.clone().multiply(old)
    if (isRigid(delta)) return [o.id, { ...o, matrix: cleaned(full).toArray() }]
    const { rigid, local } = bake(full, old)
    return [o.id, { ...o, matrix: rigid.toArray(), mesh: o.mesh.transformed(local), setting: mapSetting(o.setting, local), regions: mapRegions(o.regions, local) }]
  }))
  commit(label, (all) => all.map((o) => next.get(o.id) ?? o))
}

export function worldBox(objects: SceneObject[]) {
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity)
  for (const o of objects) {
    if (!o.mesh) continue
    const e = o.matrix, rotated = !isAxisAligned(e), p = o.mesh.positions
    if (!rotated) {
      const b = o.mesh.geometry.boundingBox!.clone().applyMatrix4(new Matrix4().fromArray(e))
      lo.min(b.min); hi.max(b.max)
      continue
    }
    // a rotated box would be too large, so measure the real vertices
    for (let r = 0; r < 3; r++) {
      let a = Infinity, b = -Infinity
      for (let i = 0; i < p.length; i += 3) {
        const x = e[r] * p[i] + e[r + 4] * p[i + 1] + e[r + 8] * p[i + 2]
        if (x < a) a = x
        if (x > b) b = x
      }
      lo.setComponent(r, Math.min(lo.getComponent(r), a + e[12 + r]))
      hi.setComponent(r, Math.max(hi.getComponent(r), b + e[12 + r]))
    }
  }
  return { min: lo, max: hi, size: hi.clone().sub(lo), center: hi.clone().add(lo).multiplyScalar(0.5) }
}
const isAxisAligned = (e: number[]) => [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => Math.abs(e[i]) < 1e-9 || Math.abs(Math.abs(e[i]) - 1) < 1e-9)

export function moveTo(id: string, axis: 0 | 1 | 2, value: number) {
  const c = worldBox([objectById(id)!]).center
  const d = new Vector3().setComponent(axis, value - c.getComponent(axis))
  transformObjects('Move', [id], new Matrix4().makeTranslation(d.x, d.y, d.z))
}

const about = (c: Vector3, m: Matrix4) =>
  new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(m).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z))

export function rotateTo(id: string, degrees: [number, number, number]) {
  const o = objectById(id)!
  const old = new Quaternion().setFromRotationMatrix(new Matrix4().fromArray(o.matrix))
  const next = new Quaternion().setFromEuler(new Euler(...(degrees.map((d) => (d * Math.PI) / 180) as [number, number, number])))
  const m = new Matrix4().makeRotationFromQuaternion(next.multiply(old.invert()))
  transformObjects('Rotate', [id], about(worldBox([o]).center, m))
}

export function rotateBy(axis: 0 | 1 | 2, degrees: number) {
  const objs = selectedMeshes()
  if (!objs.length) return
  const m = new Matrix4().makeRotationAxis(new Vector3().setComponent(axis, 1), (degrees * Math.PI) / 180)
  transformObjects('Rotate', objs.map((o) => o.id), about(worldBox(objs).center, m))
}

/** Size along the object's own axes. */
export function resizeTo(id: string, axis: 0 | 1 | 2, value: number, proportional: boolean) {
  const o = objectById(id) as MeshObject
  const b = o.mesh.geometry.boundingBox!, size = b.getSize(new Vector3()).getComponent(axis)
  if (!(value > 0.001) || size < 1e-9) return
  const k = value / size
  const s = proportional ? new Vector3(k, k, k) : new Vector3(1, 1, 1).setComponent(axis, k)
  const m = new Matrix4().fromArray(o.matrix)
  const local = about(b.getCenter(new Vector3()), new Matrix4().makeScale(s.x, s.y, s.z))
  transformObjects('Resize', [id], m.clone().multiply(local).multiply(m.clone().invert()))
}

export async function mirrorSelected(axis: 0 | 1 | 2, plane: 'object' | 'world', copy: boolean) {
  const objs = selectedMeshes()
  if (!objs.length || (!copy && lockedCheck(objs))) return
  const c = plane === 'object' ? worldBox(objs).center : new Vector3()
  const s = about(c, new Matrix4().makeScale(axis === 0 ? -1 : 1, axis === 1 ? -1 : 1, axis === 2 ? -1 : 1))
  const made = await job('Mirroring', async () => {
    const out: SceneObject[] = []
    for (const o of objs) {
      const old = new Matrix4().fromArray(o.matrix)
      const { rigid, local } = bake(s.clone().multiply(old), old)
      const index = o.mesh.index.slice()
      for (let i = 0; i < index.length; i += 3) { const t = index[i]; index[i] = index[i + 1]; index[i + 1] = t }
      const mesh = await createMesh(applyMatrix(local, o.mesh.positions), index, o.mesh.mask.slice(), o.mesh.labels.slice())
      out.push({ ...o, mesh, matrix: rigid.toArray(), regions: mapRegions(mirroredRegions(o.regions, axis), local), setting: mapSetting(o.setting, local), ...(copy ? { id: newId(), name: uniqueName(`${o.name} mirrored`, [...get().objects, ...out]) } : {}) })
    }
    return out
  })
  if (!made) return
  if (copy) commit('Mirror copy', (all) => [...all, ...made], made.map((o) => o.id))
  else commit('Mirror', (all) => all.map((o) => made.find((m) => m.id === o.id) ?? o))
}

/** Left and right teeth change places in a mirror. */
function mirroredRegions(r: Regions | null, axis: number): Regions | null {
  if (r?.kind === 'teeth' && axis === 0) {
    return { ...r, teeth: r.teeth.map((t) => ({ ...t, fdi: t.fdi ? [0, 20, 10, 40, 30][Math.floor(t.fdi / 10)] + (t.fdi % 10) : 0 })) }
  }
  return r?.kind === 'shell' ? { ...r, direction: r.direction.map((x, i) => (i === axis ? -x : x)) } : r
}

/** Move the object's origin (the symmetry centre) to the middle of its bounding box. */
export async function centreOrigin(id: string) {
  const o = objectById(id) as MeshObject
  const made = await job('Centring the origin', async () => {
    const [v, c] = centred(o.mesh.positions)
    const matrix = new Matrix4().fromArray(o.matrix).multiply(new Matrix4().makeTranslation(c.x, c.y, c.z)).toArray()
    return { matrix, regions: mapRegions(o.regions, new Matrix4().makeTranslation(-c.x, -c.y, -c.z)), setting: mapSetting(o.setting, new Matrix4().makeTranslation(-c.x, -c.y, -c.z)), mesh: await createMesh(v, o.mesh.index.slice(), o.mesh.mask.slice(), o.mesh.labels.slice()) }
  })
  if (made) update('Centre origin', [id], made)
}

export async function autoOrient(id: string) {
  const o = objectById(id) as MeshObject
  const e = encode([o])
  const r = await job('Finding the orientation', (c) => runOp<{ matrix: number[] }>('auto_orient', e.meta, e.arrays, c))
  if (!r || lockedCheck([o])) return
  // write the rotation into the vertices, so that symmetry and size follow the new axes
  const full = new Matrix4().fromArray(r.meta.matrix).multiply(new Matrix4().fromArray(o.matrix))
  const centre = new Vector3().setFromMatrixPosition(full)
  full.setPosition(0, 0, 0)
  update('Auto orient', [id], {
    matrix: new Matrix4().makeTranslation(centre.x, centre.y, centre.z).toArray(), mesh: o.mesh.transformed(full), setting: mapSetting(o.setting, full), regions: mapRegions(o.regions, full),
  })
}

// ---- mesh tools -------------------------------------------------------------------
type ToolResult = { report: MeshReport; log: string[] }

export async function meshTool(op: string, label: string, params: Record<string, unknown>, id?: string) {
  const o = (id ? objectById(id) : activeMesh()) as MeshObject | null
  if (!o?.mesh || lockedCheck([o]) || (movesInside(op, params) && fitCheck([o]))) return
  const e = encode([o])
  if (op === 'refine_masked' || params.masked) e.arrays.mask0 = o.mesh.mask
  const before = o.mesh.triangleCount
  const r = await job(label, async (c) => {
    const r = await runOp<ToolResult>(op, { ...e.meta, params }, e.arrays, c)
    c.onProgress(1, 'Preparing the view')
    return { ...r.meta, mesh: await meshAt(r.arrays, 0, r.arrays.mask0 as Float32Array | undefined) }
  }, [o])
  if (!r) return
  update(label, [o.id], { mesh: r.mesh, ...(op === 'voxel_remesh' ? { flat: false } : {}) })
  const counts = `${before.toLocaleString()} → ${r.report.triangles.toLocaleString()} triangles`
  toast('ok', [`${label}: ${counts}.`, ...r.log.map((l) => `${l}.`)].join(' '))
}

export async function repair(params: Record<string, unknown>, id?: string) {
  const o = (id ? objectById(id) : activeMesh()) as MeshObject | null
  if (!o?.mesh || lockedCheck([o])) return
  const e = encode([o])
  const r = await job('Repairing', async (c) => {
    const r = await runOp<ToolResult>('repair', { ...e.meta, params }, e.arrays, c)
    return { ...r.meta, mesh: r.meta.log.length ? await meshAt(r.arrays, 0) : null }
  }, [o])
  if (!r) return
  if (r.mesh) update('Repair', [o.id], { mesh: r.mesh })
  const rest = r.report.watertight ? 'The mesh is a closed solid.' :
    'The mesh is still not a closed solid; voxel remesh rebuilds it completely.'
  toast(r.report.watertight ? 'ok' : 'info', [...(r.log.length ? r.log.map((l) => `${l}.`) : ['Nothing to repair.']), rest].join(' '))
}

export async function analyzeObject(id: string) {
  const o = objectById(id) as MeshObject
  const e = encode([o])
  const r = await job('Checking the mesh', (c) => runOp<{ parts: ExportReport[] }>('validate', e.meta, e.arrays, c))
  return r?.meta.parts[0] ?? null
}

// ---- booleans -----------------------------------------------------------------------
type BoolResult = { reports: MeshReport[]; volume_before: number | null }
const SUFFIX: Record<BooleanKind, string[]> = {
  union: ['union'], subtract: ['cut'], intersect: ['overlap'], split: ['outside', 'inside'],
}
const booleanKey = (objs: MeshObject[], kind: string) =>
  kind + objs.map((o) => `${o.id}:${o.mesh.version}:${o.mesh.geometry.uuid}:${o.matrix.map((x) => x.toFixed(6)).join()}`).join('|')

/** Compute the boolean and show it without changing the design. The first selected object is the base. */
export async function previewBoolean(): Promise<boolean> {
  const objs = selectedMeshes(), { kind } = get().boolean
  if (objs.length < 2) { set({ preview: null }); return false }
  const key = booleanKey(objs, kind)
  if (get().preview?.key === key) return true
  const e = encode(objs)
  const r = await job(`Boolean ${kind}`, async (c) => {
    const r = await runOp<BoolResult>('boolean', { ...e.meta, params: { kind } }, e.arrays, c)
    return { meshes: await Promise.all(r.meta.reports.map((_, i) => meshAt(r.arrays, i))), before: r.meta.volume_before }
  }, objs)
  if (!r) { set({ preview: null }); return false }
  if (booleanKey(selectedMeshes(), get().boolean.kind) !== key) return false // the scene changed meanwhile
  set({ preview: { meshes: r.meshes, matrix: objs[0].matrix, hidden: objs.map((o) => o.id), key, volumeBefore: r.before } })
  return true
}

export async function applyBoolean() {
  const objs = selectedMeshes(), { kind, keep } = get().boolean
  if (!keep && lockedCheck(objs)) return
  if (!(await previewBoolean())) return
  const p = get().preview!
  const base = objs[0], out: SceneObject[] = []
  for (let i = 0; i < p.meshes.length; i++) {
    out.push({ ...base, id: newId(), locked: false, mesh: p.meshes[i],
      name: uniqueName(`${base.name} ${SUFFIX[kind][i]}`, [...get().objects, ...out]) })
  }
  const ids = objs.map((o) => o.id)
  commit(`Boolean ${kind}`, (all) => [...(keep ? patch(ids, { visible: false })(all) : all.filter((o) => !ids.includes(o.id))), ...out],
    out.map((o) => o.id))
  set({ mode: 'select' })
  toast('ok', keep ? 'Done. The original objects are kept, hidden, in the scene list.' : 'Done.')
}

export async function replaceWith(op: string, label: string, objs: MeshObject[], params: object, names: (i: number) => string, keep: boolean,
  extra: Arrays = {}) {
  const e = encode(objs)
  Object.assign(e.arrays, extra)
  const made = await job(label, async (c) => {
    const r = await runOp<BoolResult>(op, { ...e.meta, params }, e.arrays, c)
    const out: SceneObject[] = []
    for (let i = 0; i < r.meta.reports.length; i++) {
      out.push({ ...objs[0], id: newId(), locked: false, setting: null, name: uniqueName(names(i), [...get().objects, ...out]), mesh: await meshAt(r.arrays, i) })
    }
    return out
  }, objs)
  if (!made) return
  const ids = objs.map((o) => o.id)
  commit(label, (all) => [...(keep ? patch(ids, { visible: false })(all) : all.filter((o) => !ids.includes(o.id))), ...made],
    made.map((o) => o.id))
}

export function applySlice() {
  const objs = selectedMeshes(), { axis, offset, keep } = get().slice
  if (objs.length !== 1) return toast('info', 'Select one object to slice.')
  const base = objs[0]
  const names = keep === 'both' ? ['A', 'B'] : ['part']
  return replaceWith('slice', 'Slice', objs, { normal: [0, 1, 2].map((k) => (k === axis ? 1 : 0)), offset, keep },
    (i) => `${base.name} ${names[i]}`, true)
}
export function separateParts() {
  const o = activeMesh()
  if (o && !lockedCheck([o])) return replaceWith('separate', 'Separate parts', [o], {}, (i) => `${o.name} ${i + 1}`, false)
}
export function mergeSelected() {
  const objs = selectedMeshes()
  if (objs.length < 2) return toast('info', 'Select two or more objects to merge.')
  if (!lockedCheck(objs)) return replaceWith('merge', 'Merge', objs, {}, () => objs[0].name, false)
}

// ---- mask ---------------------------------------------------------------------------
export function editMask(what: 'clear' | 'invert') {
  const o = activeMesh()
  if (!o || lockedCheck([o])) return
  const before = o.mesh.mask.slice()
  const after = what === 'clear' ? new Float32Array(before.length) : before.map((x) => 1 - x)
  if (before.every((x, i) => x === after[i])) return
  const n = before.length, vertices = new Uint32Array(n).map((_, i) => i)
  const k = kernelFor(o.mesh), rec = { kind: 'mask' as const, vertices, before, after }
  k.restore(rec, 'after')
  commitStroke(what === 'clear' ? 'Clear mask' : 'Invert mask', rec, (r, to) => k.restore(r, to))
}

// ---- export --------------------------------------------------------------------------
export async function exportObjects(o: { scope: 'selected' | 'visible'; format: 'stl' | 'obj' | 'ply'; original: boolean }) {
  const { objects, placement } = get()
  let objs = o.scope === 'selected' ? selectedMeshes() : objects.filter((x): x is MeshObject => !!x.mesh && isVisible(objects, x))
  if (!objs.length) return toast('info', 'There is nothing to export.')
  const open = objs.find((x) => x.setting && !x.setting.done && x.setting.stones.length + x.setting.prongs.length + x.setting.items.length > 0)
  if (open) toast('info', `The stones, prongs and text of '${open.name}' are only a layout. Use Build into the metal first if the file should contain them.`)
  if (o.original && placement) {
    const back = new Matrix4().fromArray(placement).invert()
    objs = objs.map((x) => ({ ...x, matrix: back.clone().multiply(new Matrix4().fromArray(x.matrix)).toArray() }))
  }
  const e = encode(objs)
  const r = await job('Checking and exporting', (c) =>
    runOp<{ ok: boolean; parts: ExportReport[]; size: number[] }>('export', { ...e.meta, format: o.format }, e.arrays, c))
  if (!r) return
  const base = objs.length === 1 ? objs[0].name : get().projectName ?? 'Grillz'
  set({
    dialog: { kind: 'exportResult', file: `${base.replace(/[\\/:*?"<>|]+/g, '_')}.${o.format}`,
      bytes: r.arrays.file as Uint8Array<ArrayBuffer>, ...r.meta },
  })
}

export function download(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

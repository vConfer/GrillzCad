/** Actions for teeth, grills, surface curves and drawn cuts. */
import { Matrix4, Vector3 } from 'three'
import { runOp, type MeshReport } from './api'
import {
  centred, encode, job, lockedCheck, make, meshAt, meshTool, replaceWith, uniqueName, update, type MeshObject,
} from './actions'
import { resnap } from './gems'
import { createMesh } from './meshFactory'
import type { MeshData } from './meshData'
import {
  directionOf, labelSpots, MAX_LABEL, numberTeeth, tiltOf, type Arch, type Regions, type ShellReport, type ShellSettings, type Tooth,
} from './regions'
import {
  activeMesh, commit, get, objectById, push, selectedMeshes, set, toast,
  type CurveTool, type CutTool, type SceneObject, type SurfaceCurve, type TeethTool,
} from './store'

export const setTeeth = (v: Partial<TeethTool>) => set((s) => ({ teeth: { ...s.teeth, ...v } }))
export const setShell = (v: Partial<ShellSettings>) => set((s) => ({ shell: { ...s.shell, ...v } }))
export const setCurveTool = (v: Partial<CurveTool>) => set((s) => ({ curveTool: { ...s.curveTool, ...v } }))
export const setCut = (v: Partial<CutTool>) => set((s) => ({ cut: { ...s.cut, ...v } }))

type TeethRegions = Extract<Regions, { kind: 'teeth' }>
export const teethOf = (o: SceneObject | null): TeethRegions | null => (o?.regions?.kind === 'teeth' ? o.regions : null)
const isShell = (o: SceneObject | null) => o?.regions?.kind === 'shell'
/** Picked labels of an object that still exist. */
export function pickedTeeth(o: SceneObject | null, t = get().teeth): number[] {
  const r = teethOf(o)
  return r && t.of === o!.id ? t.selected.filter((l) => r.teeth.some((x) => x.label === l)) : []
}
export const pick = (o: SceneObject, selected: number[]) => setTeeth({ of: o.id, selected })

/** The object to find or edit teeth on, with a message when there is none. */
function target(): MeshObject | null {
  const o = activeMesh()
  if (!o) { toast('info', 'Select the scan first.'); return null }
  if (isShell(o)) { toast('info', `'${o.name}' is a grill. Select the scan with the teeth.`); return null }
  return lockedCheck([o]) ? null : o
}

/** Write new labels as one undoable step. `teeth` lists the teeth that exist afterwards. */
export function writeLabels(id: string, label: string, next: Uint8Array, teeth: Tooth[], arch: Arch, selected?: number[]) {
  const o = objectById(id) as MeshObject, mesh = o.mesh, before = mesh.labels, r = teethOf(o)
  if (r?.guide) {
    const x = inOrder(o, next, r.teeth)
    next = x.labels; teeth = x.teeth; selected = selected?.map((l) => x.to[l]).filter(Boolean)
  }
  const changed: number[] = []
  for (let v = 0; v < next.length; v++) if (next[v] !== before[v]) changed.push(v)
  const vertices = Uint32Array.from(changed)
  const was = Uint8Array.from(vertices, (v) => before[v]), now = Uint8Array.from(vertices, (v) => next[v])
  finishLabels(o, label, vertices, was, now, { kind: 'teeth', arch, teeth, ...(r?.guide && { guide: true }) }, selected)
}

/** Shared by the panel and the paint brush: the labels may already be written. */
export function finishLabels(o: MeshObject, label: string, vertices: Uint32Array, was: ArrayLike<number>, now: ArrayLike<number>,
  regions: Regions, selected?: number[]) {
  const old = o.regions, oldPick = get().teeth, mesh = o.mesh
  const run = (values: ArrayLike<number>, r: Regions | null, t: Partial<TeethTool>) => {
    for (let i = 0; i < vertices.length; i++) { mesh.labels[vertices[i]] = values[i]; mesh.markDirty(vertices[i]) }
    mesh.upload('label')
    set((s) => ({ objects: s.objects.map((x) => (x.id === o.id ? { ...x, regions: r } : x)), teeth: { ...s.teeth, ...t } }))
  }
  const pickNow = { of: o.id, selected: selected ?? (oldPick.of === o.id ? oldPick.selected : []) }
  run(now, regions, pickNow)
  push({ label, bytes: vertices.byteLength + vertices.length * 2,
    undo: () => run(was, old, { of: oldPick.of, selected: oldPick.selected }), redo: () => run(now, regions, pickNow) })
}

/** The teeth of a shell are simply called 1, 2, 3 from left to right, so their labels follow that order. */
function inOrder(o: MeshObject, labels: Uint8Array, known: Tooth[]) {
  const at = centresOf(o, labels), mid = (Math.min(...at.map((c) => c.x)) + Math.max(...at.map((c) => c.x))) / 2, back = Math.min(...at.map((c) => c.z)) - 5
  const to = new Uint8Array(256), seen = new Set<number>()
  at.sort((a, b) => Math.atan2(a.x - mid, a.z - back) - Math.atan2(b.x - mid, b.z - back)).forEach((c, i) => { to[c.label] = i + 1 })
  const teeth = at.map((c) => {
    const fdi = known.find((t) => t.label === c.label)?.fdi ?? 0, fresh = fdi && !seen.has(fdi)
    seen.add(fdi)
    return { label: to[c.label], fdi: fresh ? fdi : 0 }
  })
  return { labels: labels.map((l) => to[l]), teeth, to }
}

/** Teeth numbered by their place on the arch. */
export const renumbered = (o: MeshObject, labels: Uint8Array, arch: Arch): Tooth[] => numberTeeth(centresOf(o, labels), arch)

function centresOf(o: MeshObject, labels: Uint8Array) {
  const m = new Matrix4().fromArray(o.matrix), { positions: p } = o.mesh, sum = new Float64Array(256 * 4)
  for (let v = 0; v < labels.length; v++) {
    const k = labels[v] * 4
    if (!k) continue
    sum[k] += p[v * 3]; sum[k + 1] += p[v * 3 + 1]; sum[k + 2] += p[v * 3 + 2]; sum[k + 3]++
  }
  const c: { label: number; x: number; z: number }[] = [], q = new Vector3()
  for (let l = 1; l < 256; l++) {
    const n = sum[l * 4 + 3]
    if (n) { q.set(sum[l * 4] / n, sum[l * 4 + 1] / n, sum[l * 4 + 2] / n).applyMatrix4(m); c.push({ label: l, x: q.x, z: q.z }) }
  }
  return c
}

export async function findTeeth() {
  const o = target()
  if (!o) return
  const { arch, sensitivity, clean } = get().teeth, e = encode([o])
  const r = await job('Finding the teeth', async (c) => {
    const x = await runOp<{ removed_mm2: number; teeth: (Tooth & { confidence: number })[] }>('segment',
      { ...e.meta, params: { arch, sensitivity, clean } }, e.arrays, c)
    return { ...x, mesh: x.arrays.v0 ? await meshAt(x.arrays, 0) : null }
  }, [o])
  if (!r) return
  const teeth = r.meta.teeth.map(({ label, fdi }) => ({ label, fdi }))
  if (r.mesh) {
    update('Find teeth', [o.id], { mesh: r.mesh, regions: { kind: 'teeth', arch, teeth } })
    setTeeth({ of: o.id, selected: [] })
  } else writeLabels(o.id, 'Find teeth', r.arrays.labels0 as Uint8Array, teeth, arch, [])
  const weak = r.meta.teeth.filter((t) => t.confidence < 0.25).length
  toast('ok', `${teeth.length} teeth found. Compare the coloured borders with the scan${weak ? `; ${weak} had a faint border` : ''}.${
    r.mesh ? ` ${Math.round(r.meta.removed_mm2)} mm² of scan noise between them was removed; Undo brings it back.` : ''}`)
}

export function setArch(arch: Arch) {
  setTeeth({ arch })
  const o = activeMesh(), r = teethOf(o)
  if (o && r && r.arch !== arch) update('Change arch', [o.id], { regions: { ...r, arch, teeth: renumbered(o, o.mesh.labels, arch) } })
}
export function renumber() {
  const o = target(), r = teethOf(o)
  if (o && r) update('Number the teeth', [o.id], { regions: { ...r, teeth: renumbered(o, o.mesh.labels, r.arch) } })
}
export function setToothNumber(label: number, fdi: number) {
  const o = target(), r = teethOf(o)
  if (!o || !r) return
  if (r.teeth.some((t) => t.fdi === fdi && t.label !== label)) toast('info', 'Another tooth already had that number. It is now without one.')
  update('Tooth number', [o.id], { regions: { ...r,
    teeth: r.teeth.map((t) => (t.label === label ? { ...t, fdi } : t.fdi === fdi ? { ...t, fdi: 0 } : t)) } })
}

const relabel = (o: MeshObject, change: (l: number, v: number) => number) => o.mesh.labels.map(change)

export function mergeTeeth() {
  const o = target(), sel = pickedTeeth(o)
  if (!o || sel.length < 2) return toast('info', 'Pick two or more teeth to merge.')
  const keep = sel[0], next = relabel(o, (l) => (sel.includes(l) ? keep : l)), { arch } = teethOf(o)!
  writeLabels(o.id, 'Merge teeth', next, renumbered(o, next, arch), arch, [keep])
}
export function eraseTeeth() {
  const o = target(), sel = pickedTeeth(o)
  if (!o || !sel.length) return
  const r = teethOf(o)!
  writeLabels(o.id, 'Turn into gum', relabel(o, (l) => (sel.includes(l) ? 0 : l)), r.teeth.filter((t) => !sel.includes(t.label)), r.arch, [])
}
export function freeLabel(labels: Uint8Array) {
  const used = new Uint8Array(256)
  for (const l of labels) used[l] = 1
  for (let l = 1; l <= MAX_LABEL; l++) if (!used[l]) return l
  return 0
}

/** Split the tooth under a line on the screen. The plane goes through the line, along the view. */
export function splitTooth(o: MeshObject, point: Vector3, normal: Vector3, label: number) {
  if (lockedCheck([o])) return
  const inv = new Matrix4().fromArray(o.matrix).invert()
  const p = point.clone().applyMatrix4(inv), n = normal.clone().transformDirection(inv), { positions: q, labels } = o.mesh
  const fresh = freeLabel(labels)
  const side = (v: number) => (q[v * 3] - p.x) * n.x + (q[v * 3 + 1] - p.y) * n.y + (q[v * 3 + 2] - p.z) * n.z > 0
  const next = relabel(o, (l, v) => (l === label && side(v) ? fresh : l))
  let a = 0, b = 0
  for (let v = 0; v < next.length; v++) { if (next[v] === fresh) a++; else if (next[v] === label) b++ }
  if (!fresh || Math.min(a, b) < 10) return toast('info', 'The line has to cross the tooth from one side to the other.')
  const { arch } = teethOf(o)!
  writeLabels(o.id, 'Split tooth', next, renumbered(o, next, arch), arch, [label, fresh])
}

export async function smoothBorders() {
  const o = target(), r = teethOf(o)
  if (!o || !r) return
  const e = encode([o])
  const x = await job('Smoothing the borders', (c) => runOp('smooth_labels', { ...e.meta, params: { mm: 0.5 } }, e.arrays, c), [o])
  if (!x) return
  const next = x.arrays.labels0 as Uint8Array, left = new Set(next)
  writeLabels(o.id, 'Smooth borders', next, r.teeth.filter((t) => left.has(t.label)), r.arch)
}

/** Pick teeth by their place: 3 picks the six front teeth. */
export function pickFront(perSide: number) {
  const o = activeMesh(), r = teethOf(o)
  if (o && r) pick(o, r.teeth.filter((t) => t.fdi && t.fdi % 10 <= perSide).map((t) => t.label))
}

// ---- grill ---------------------------------------------------------------------------------
/** What the backend needs to build a grill over these teeth. */
export function shellParams(o: MeshObject, s: ShellSettings, teeth: number[]) {
  const m = new Matrix4().fromArray(o.matrix), at = new Map(labelSpots(o.mesh).map((x) => [x.label, new Vector3(...x.center).applyMatrix4(m)]))
  const all = [...at.values()], cx = all.reduce((a, c) => a + c.x, 0) / all.length, back = Math.min(...all.map((c) => c.z)) - 5
  const order = [...at.keys()].sort((a, b) => Math.atan2(at.get(a)!.x - cx, at.get(a)!.z - back) - Math.atan2(at.get(b)!.x - cx, at.get(b)!.z - back))
  return { ...s, teeth, order, direction: directionOf(s.tilt_front, s.tilt_side),
    border_width: s.border ? s.border_width : 0, border_height: s.border ? s.border_height : 0 }
}
export async function createGrill() {
  const o = activeMesh(), r = teethOf(o), teeth = pickedTeeth(o)
  if (!o || !r) return toast('info', 'Select the scan and find its teeth first.')
  if (!teeth.length) return toast('info', 'Pick the teeth to cover first.')
  const s = get().shell, e = encode([o]), params = shellParams(o, s, teeth)
  const x = await job('Building the grill', async (c) => {
    const x = await runOp<{ report: ShellReport; direction: number[] }>('grill_shell', { ...e.meta, params }, e.arrays, c)
    const [v, centre] = centred(x.arrays.v0 as Float32Array)
    return { ...x.meta, matrix: new Matrix4().makeTranslation(centre.x, centre.y, centre.z).toArray(),
      mesh: await createMesh(v, x.arrays.f0 as Uint32Array, undefined, x.arrays.labels0 as Uint8Array) }
  }, [o])
  if (!x) return
  const tilt = tiltOf(x.direction), rounded = { tilt_front: Math.round(tilt.front * 10) / 10, tilt_side: Math.round(tilt.side * 10) / 10 }
  const regions: Regions = { kind: 'shell', locked: true, report: x.report, source: o.id, direction: x.direction, covered: teeth,
    settings: { ...s, ...rounded } }
  // a grill from the same scan that was not worked on since is replaced; anything else is kept
  const old = get().objects.find((g) => g.regions?.kind === 'shell' && g.regions.source === o.id && g.regions.report && g.mesh?.version === 0 && g.id === lastGrill)
  const g = make({ name: old?.name ?? uniqueName('Grill'), mesh: x.mesh, matrix: x.matrix, material: old?.material ?? 'yellow', regions,
    setting: old?.setting ? resnap(old.setting, x.mesh, new Matrix4().fromArray(x.matrix).invert().multiply(new Matrix4().fromArray(old.matrix))) : null })
  lastGrill = g.id
  commit(old ? 'Rebuild grill' : 'Create grill', (list) => [...list.filter((y) => y.id !== old?.id), g])
  setShell(rounded)
  set((v) => ({ fit: { ...v.fit, ...rounded, grill: null, scan: null } }))
  if (x.report.pieces > 1 && s.connected) toast('info', `The grill has ${x.report.pieces} separate pieces. Cover more of the teeth, or raise the connector thickness.`)
  else toast('ok', 'The grill is ready. Click it to sculpt; its fitting surface is locked.')
}
let lastGrill = ''

export async function findDirection() {
  const o = activeMesh(), teeth = pickedTeeth(o)
  if (!o || !teeth.length) return toast('info', 'Pick the teeth to cover first.')
  const e = encode([o])
  const r = await job('Finding the best direction', (c) =>
    runOp<{ direction: number[] }>('insertion_direction', { ...e.meta, params: { teeth } }, e.arrays, c), [o])
  if (!r) return
  const t = tiltOf(r.meta.direction)
  setShell({ auto_direction: false, tilt_front: Math.round(t.front * 10) / 10, tilt_side: Math.round(t.side * 10) / 10 })
}
export function setFitLock(id: string, locked: boolean) {
  const o = objectById(id)
  if (o?.regions?.kind === 'shell') update(locked ? 'Lock fitting surface' : 'Unlock fitting surface', [id], { regions: { ...o.regions, locked } })
}

// ---- curves ----------------------------------------------------------------------------------
/** Change the curve as an undoable step. */
export function editCurve(label: string, curve: SurfaceCurve | null) {
  const before = get().curve
  if (before === curve) return
  set({ curve })
  push({ label, bytes: 1000, undo: () => set({ curve: before }), redo: () => set({ curve }) })
}
function curveJob(op: string, label: string, params: Record<string, unknown>) {
  const c = get().curve, o = c && (objectById(c.object) as MeshObject | undefined)
  if (!c || !o?.mesh || c.points.length < 2) { toast('info', 'Click on an object to draw a curve first.'); return null }
  const e = encode([o])
  e.arrays.curve = curvePoints(o.mesh, c).slice()
  return { o, c, run: (ctx: Parameters<typeof runOp>[3]) => runOp<{ report: MeshReport; log: string[] }>(op, { ...e.meta, params: { closed: c.closed, ...params } }, e.arrays, ctx), label }
}

export async function applyStrip(kind: 'border' | 'groove' | 'separate') {
  const t = get().curveTool, label = { border: 'Raised border', groove: 'Groove', separate: 'Border as object' }[kind]
  const j = curveJob('curve_strip', label, { kind, ...t })
  if (!j || (kind !== 'separate' && lockedCheck([j.o]))) return
  const mesh = await job(label, async (c) => meshAt((await j.run(c)).arrays, 0), [j.o])
  if (!mesh) return
  if (kind === 'separate') {
    const made = make({ name: uniqueName(`${j.o.name} border`), mesh, matrix: j.o.matrix, material: j.o.material })
    commit(label, (all) => [...all, made])
  } else update(label, [j.o.id], { mesh, ...(j.o.mesh.triangleCount < 20000 ? { flat: false } : {}) })
}
export async function applyTrim(keep: 'inside' | 'outside') {
  const { curve, curveTool } = get()
  if (curve && !curve.closed) return toast('info', 'Close the curve first: click its first point.')
  const j = curveJob('curve_trim', 'Trim', { keep, depth: curveTool.depth })
  if (!j || lockedCheck([j.o])) return
  const mesh = await job('Trimming', async (c) => meshAt((await j.run(c)).arrays, 0), [j.o])
  if (mesh) { update('Trim', [j.o.id], { mesh }); editCurve('Clear curve', null) }
}

/** Use a closed curve as the border of a tooth: a new one, or the picked one. */
export async function curveToTooth(which: 'new' | 'picked') {
  const { curve } = get()
  if (curve && !curve.closed) return toast('info', 'Close the curve first: click its first point.')
  const j = curveJob('curve_region', 'Tooth from curve', {})
  if (!j || lockedCheck([j.o])) return
  if (isShell(j.o)) return toast('info', 'Teeth can only be marked on a scan.')
  const r = teethOf(j.o), sel = pickedTeeth(j.o)
  if (which === 'picked' && sel.length !== 1) return toast('info', 'Pick one tooth to give it this border.')
  const x = await job('Filling the curve', (c) => j.run(c), [j.o])
  if (!x) return
  const inside = x.arrays.inside as Uint8Array, label = which === 'picked' ? sel[0] : freeLabel(j.o.mesh.labels)
  const next = relabel(j.o, (l, v) => (inside[v] ? label : l === label ? 0 : l)), left = new Set(next)
  const arch = r?.arch ?? get().teeth.arch
  const teeth = which === 'picked' ? r!.teeth.filter((t) => left.has(t.label)) : renumbered(j.o, next, arch)
  writeLabels(j.o.id, 'Tooth from curve', next, teeth, arch, [label])
  set({ curve: null, mode: 'teeth' })
}

/** Turn the border of the picked teeth into a curve that can be edited. */
export async function borderToCurve() {
  const o = target(), sel = pickedTeeth(o)
  if (!o || !sel.length) return toast('info', 'Pick a tooth first.')
  const e = encode([o])
  const r = await job('Tracing the border', (c) =>
    runOp('label_border', { ...e.meta, params: { labels: sel, spacing_mm: 1.6 } }, e.arrays, c), [o])
  if (!r) return
  const a = r.arrays.curve as Float32Array, points: [number, number, number][] = []
  for (let i = 0; i < a.length; i += 3) points.push([a[i], a[i + 1], a[i + 2]])
  set({ mode: 'curve' })
  editCurve('Border to curve', { object: o.id, points, closed: true })
}

export function smoothCurve() {
  const c = get().curve, o = c && (objectById(c.object) as MeshObject)
  if (!c || !o?.mesh || c.points.length < 3) return
  const n = c.points.length
  const points = c.points.map((p, i) => {
    if (!c.closed && (i === 0 || i === n - 1)) return p
    const a = c.points[(i + n - 1) % n], b = c.points[(i + 1) % n]
    return project(o.mesh, new Vector3(...[0, 1, 2].map((k) => p[k] / 2 + (a[k] + b[k]) / 4) as [number, number, number]))
  })
  editCurve('Smooth curve', { ...c, points })
}

const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
function project(mesh: MeshData, p: Vector3): [number, number, number] {
  mesh.bvh.closestPointToPoint(p, hit)
  return hit.point.toArray()
}

/** The smooth line through the control points, laid onto the surface. Object coordinates, 3 per point. */
export function curvePoints(mesh: MeshData, c: SurfaceCurve, step = 0.12): Float32Array {
  const n = c.points.length
  if (n < 2) return new Float32Array(c.points.flat())
  const P = c.points.map((p) => new Vector3(...p)), out: number[] = []
  const at = (i: number) => (c.closed ? P[(i + n) % n] : i < 0 ? P[0].clone().multiplyScalar(2).sub(P[1]) : i >= n ? P[n - 1].clone().multiplyScalar(2).sub(P[n - 2]) : P[i])
  const q = new Vector3()
  for (let i = 0, l = c.closed ? n : n - 1; i < l; i++) {
    const [a, b, d, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    // centripetal Catmull-Rom: passes through every point and never loops
    const k = (x: Vector3, y: Vector3) => Math.max(1e-4, Math.sqrt(x.distanceTo(y)))
    const t1 = k(a, b), t2 = t1 + k(b, d), t3 = t2 + k(d, e), m = Math.max(1, Math.ceil(b.distanceTo(d) / step))
    for (let j = 0; j < m; j++) {
      const t = t1 + ((t2 - t1) * j) / m
      for (let x = 0; x < 3; x++) {
        const A = a.getComponent(x), B = b.getComponent(x), D = d.getComponent(x), E = e.getComponent(x)
        const a1 = (A * (t1 - t) + B * t) / t1, a2 = (B * (t2 - t) + D * (t - t1)) / (t2 - t1), a3 = (D * (t3 - t) + E * (t - t2)) / (t3 - t2)
        const b1 = (a1 * (t2 - t) + a2 * t) / t2, b2 = (a2 * (t3 - t) + a3 * (t - t1)) / (t3 - t1)
        q.setComponent(x, (b1 * (t2 - t) + b2 * (t - t1)) / (t2 - t1))
      }
      out.push(...project(mesh, q))
    }
  }
  if (!c.closed) out.push(...project(mesh, P[n - 1]))
  return new Float32Array(out)
}
export function curveLength(p: Float32Array, closed: boolean) {
  let l = 0
  for (let i = closed ? 0 : 3; i < p.length; i += 3) {
    const j = i ? i - 3 : p.length - 3
    l += Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1], p[i + 2] - p[j + 2])
  }
  return l
}

// ---- drawn cut ---------------------------------------------------------------------------------
export async function applyDrawnCut() {
  const { outline, cut } = get(), objs = selectedMeshes()
  if (!outline) return toast('info', 'Draw a shape over the object first.')
  if (objs.length !== 1) return toast('info', 'Select one object to cut.')
  const o = objs[0], names = cut.keep === 'both' ? ['outside', 'inside'] : ['cut']
  await replaceWith('cut_drawn', 'Drawn cut', objs, { keep: cut.keep, near: outline.near, far: outline.far },
    (i) => `${o.name} ${names[i]}`, true, { outline: new Float32Array(outline.points.flat()) })
}

export const edgeFinish = (id: string, p: { style: string; size: number; second: number; angle: number; masked: boolean }) =>
  meshTool('edge_finish', { round: 'Round edges', chamfer: 'Chamfer', bevel: 'Bevel' }[p.style]!, p, id)

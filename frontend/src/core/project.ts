/** Saving, opening, autosave and recovery. A project is one .gcad file with every mesh and setting. */
import { api } from './api'
import { isBusy, job } from './actions'
import { NO_DESIGN } from './designs'
import { createMesh } from './meshFactory'
import { pack, unpack, type Arrays } from './protocol'
import { get, set, toast, type SceneObject } from './store'

const FORMAT = 1
interface ProjectMeta {
  format: number; app: string; name: string | null
  objects: (Omit<SceneObject, 'mesh'> & { mesh: number | null })[]
  shell?: ReturnType<typeof get>['shell']; fit?: Partial<ReturnType<typeof get>['fit']>; symmetry: [boolean, boolean, boolean]; brushes: ReturnType<typeof get>['brushes']; placement: number[] | null
  measurements: ReturnType<typeof get>['measurements']
  jewelry?: Partial<Pick<ReturnType<typeof get>, 'gem' | 'seat' | 'beads' | 'stoneTool' | 'prongTool' | 'textTool'>>
  look?: Partial<Pick<ReturnType<typeof get>, 'gemstone' | 'photo'>>
}

export function serialize(name: string | null) {
  const s = get(), arrays: Arrays = {}
  let n = 0
  const objects = s.objects.map(({ mesh, ...o }) => {
    if (!mesh) return { ...o, mesh: null }
    arrays[`v${n}`] = mesh.positions
    arrays[`f${n}`] = mesh.index
    if (mesh.mask.some((x) => x > 0)) arrays[`mask${n}`] = mesh.mask
    if (mesh.hasLabels) arrays[`labels${n}`] = mesh.labels
    return { ...o, mesh: n++ }
  })
  const meta: ProjectMeta = { format: FORMAT, app: 'Grand Couer CAD', name, objects, shell: s.shell, fit: { ...s.fit, lift: 0, paint: false }, symmetry: s.symmetry,
    // imported stamp pictures are not stored in projects
    brushes: { ...s.brushes, stamp: { ...s.brushes.stamp, stamp: s.brushes.stamp.stamp.kind === 'image' ? { kind: 'round' } : s.brushes.stamp.stamp } },
    placement: s.placement, measurements: s.measurements,
    look: { gemstone: s.gemstone, photo: s.photo },
    jewelry: { gem: s.gem, seat: s.seat, beads: s.beads, stoneTool: { ...s.stoneTool, selected: [] }, prongTool: { ...s.prongTool, selected: [] },
      textTool: { ...s.textTool, picture: null, selected: null, letter: null } } }
  return pack(meta, arrays)
}

async function restore(data: ArrayBuffer, recovered: boolean) {
  const { meta, arrays } = unpack<ProjectMeta>(data)
  if (!Array.isArray(meta.objects)) throw new Error('This file does not contain a project.')
  if (meta.format > FORMAT) throw new Error('This project was saved by a newer version of Grand Couer CAD.')
  const objects: SceneObject[] = []
  for (const o of meta.objects) {
    objects.push({ ...o, regions: o.regions ?? null, setting: o.setting ?? null, finish: o.finish ?? null, pattern: o.pattern ?? null, design: o.design ?? null, mesh: o.mesh === null ? null : await createMesh(arrays[`v${o.mesh}`] as Float32Array,
      arrays[`f${o.mesh}`] as Uint32Array, arrays[`mask${o.mesh}`] as Float32Array | undefined, arrays[`labels${o.mesh}`] as Uint8Array | undefined) })
  }
  set((s) => ({
    objects, selection: [], mode: 'select', preview: null, curve: null, outline: null, projectName: meta.name, shell: { ...s.shell, ...meta.shell }, fit: { ...s.fit, grill: null, scan: null, ...meta.fit }, fitResult: null, undercutResult: null, symmetry: meta.symmetry,
    brushes: { ...s.brushes, ...meta.brushes }, placement: meta.placement, measurements: meta.measurements ?? [],
    gem: { ...s.gem, ...meta.jewelry?.gem }, seat: { ...s.seat, ...meta.jewelry?.seat }, beads: { ...s.beads, ...meta.jewelry?.beads }, stoneTool: { ...s.stoneTool, ...meta.jewelry?.stoneTool },
    prongTool: { ...s.prongTool, ...meta.jewelry?.prongTool }, textTool: { ...s.textTool, ...meta.jewelry?.textTool }, check: null, shaped: {}, chart: null, designTool: NO_DESIGN,
    gemstone: meta.look?.gemstone ?? s.gemstone, photo: { ...s.photo, ...meta.look?.photo }, castResult: null,
    history: { past: [], future: [] }, revision: s.revision + 1, savedRevision: recovered ? -1 : s.revision + 1, dialog: null,
  }))
}

export const isDirty = (s = get()) => s.revision !== s.savedRevision && (s.objects.length > 0 || s.projectName !== null)

export async function saveProject(name = get().projectName, overwrite = true): Promise<boolean> {
  if (!name) { set({ dialog: { kind: 'saveAs' } }); return false }
  const revision = get().revision
  const r = await job('Saving', () => api.save(name, serialize(name), overwrite))
  if (!r) return false
  set({ projectName: name, savedRevision: revision, dialog: null })
  void api.dropAutosave().catch(() => {})
  toast('ok', `Saved to ${r.path}`)
  return true
}

export const openProject = (name: string) => job(`Opening ${name}`, async () => restore(await api.load(name), false))
export const openFile = (f: File) => job(`Opening ${f.name}`, async () => restore(await f.arrayBuffer(), true))
export const recoverAutosave = () => job('Recovering', async () => restore(await api.loadAutosave(), true))

export function newProject() {
  set((s) => ({ objects: [], selection: [], mode: 'select', preview: null, curve: null, outline: null, fitResult: null, undercutResult: null, check: null, castResult: null, shaped: {}, chart: null, designTool: NO_DESIGN, projectName: null, placement: null, measurements: [],
    history: { past: [], future: [] }, revision: s.revision + 1, savedRevision: s.revision + 1, dialog: null }))
  void api.dropAutosave().catch(() => {})
}

const AUTOSAVE_MS = 30_000
let autosaved = 0
/** Save a recovery copy regularly while there are unsaved changes and nothing else is going on. */
export function startAutosave(isIdle: () => boolean) {
  const t = setInterval(async () => {
    const { revision, projectName, objects } = get()
    if (!objects.length || !isDirty() || revision === autosaved || isBusy() || !isIdle()) return
    try {
      await api.saveAutosave(serialize(projectName))
      autosaved = revision
    } catch (e) { console.warn('Autosave failed', e) }
  }, AUTOSAVE_MS)
  return () => clearInterval(t)
}

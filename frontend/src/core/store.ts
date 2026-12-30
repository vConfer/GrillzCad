import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import { BRUSHES, brushDefaults, type BrushId, type BrushSettings } from '../sculpt/brushes'
import type { StrokeRecord, SymmetryAxes } from '../sculpt/kernel'
import type { ExportReport, MeshReport } from './api'
import type { FitResult, UndercutResult } from './fit'
import type { CheckResult, FontInfo, Shaped } from './jewelry'
import { DEFAULT_BEADS, DEFAULT_SEAT, GEMS, type Beads, type Gem, type Seat, type Setting } from './gems'
import { loadWorkshop, type CastingResult, type CastingTool, type Pattern } from './casting'
import type { Finish, GemstoneId, MaterialId } from './materials'
import { DEFAULT_PHOTO, type PhotoSettings } from './photo'
import type { MeshData } from './meshData'
import { DEFAULT_SHELL, type Arch, type Numbering, type Regions, type ShellSettings } from './regions'
import type { StoneChart } from './chart'
import type { DesignTool, GrillDesign } from './designs'

export interface SceneObject {
  id: string
  name: string
  type: 'mesh' | 'group'
  parent: string | null
  visible: boolean
  locked: boolean
  /** column-major world matrix; rotation and translation only, scale is baked into the mesh */
  matrix: number[]
  material: MaterialId
  flat: boolean
  mesh: MeshData | null
  /** what the labels of the mesh stand for */
  regions: Regions | null
  /** stones, prongs and text on this object */
  setting: Setting | null
  /** own look of this object; null = as its material */
  finish: Finish | null
  /** set on the enlarged copy that is printed and cast */
  pattern: Pattern | null
  /** set on a grill with custom tooth faces: what it was made from */
  design: GrillDesign | null
}

export type Mode = 'select' | 'translate' | 'rotate' | 'scale' | 'sculpt' | 'measure' | 'slice' | 'boolean' | 'teeth' | 'grill' | 'curve' | 'cut' | 'fit' | 'section' | 'design' | 'stones' | 'prongs' | 'text' | 'cast' | 'photo'
export type BooleanKind = 'union' | 'subtract' | 'intersect' | 'split'

export interface TeethTool {
  arch: Arch; sensitivity: number; /** cut off scan noise between the teeth */ clean: boolean; numbering: Numbering
  tool: 'select' | 'paint' | 'split'; radius: number; paint: 'tooth' | 'new' | 'gum'
  /** labels picked on object `of` */
  selected: number[]; of: string | null
}
/** Curve on a surface: control points in the object's coordinates. */
export interface SurfaceCurve { object: string; points: [number, number, number][]; closed: boolean }
export interface CurveTool {
  width: number; height: number; profile: 'flat' | 'round'; place: 'centre' | 'left' | 'right'; rounding: number; depth: number
}
/** Shape drawn on the screen: points in view units, and two planes across the view (origin, x, y) in world space. */
export interface Outline { points: [number, number][]; near: number[]; far: number[] }
export interface CutTool { shape: 'lasso' | 'polygon' | 'rectangle' | 'ellipse'; keep: 'outside' | 'inside' | 'both' }

export interface FitTool {
  /** chosen objects; null picks the obvious ones */
  grill: string | null; scan: string | null
  tilt_front: number; tilt_side: number
  /** grill the direction was taken from */
  of: string | null
  show: 'clearance' | 'wall' | 'path' | 'undercut' | 'none'
  /** clearance range in mm that counts as right */
  low: number; high: number
  /** thinnest wall and largest grip in mm that are accepted */
  wall: number; grip: number
  /** mm that the grill is lifted off the teeth in the view */
  lift: number
  hideScan: boolean
  paint: boolean; radius: number; relief: number
}
export interface SectionTool {
  kind: 'upright' | 'flat'; angle: number; at: [number, number, number]
  /** hide one side of the plane in the 3D view */
  clip: boolean; flip: boolean
}

export interface StoneTool {
  tool: 'select' | 'place' | 'paint' | 'erase'; diameter: number; area: 'teeth' | 'mask' | 'curve'; pattern: 'grid' | 'pave' | 'rows' | 'outline'
  /** metal between the stones and the edge of the area */ margin: number
  angle: number; /** brush */ radius: number; selected: string[]
  /** also use smaller stones, down to `smallest`, where the chosen size leaves metal bare */ gaps: boolean; smallest: number
  /** only sizes that the wall carries */ thick: boolean
  /** show the stones standing on the metal instead of at their real depth, where the metal hides most of them */ raised: boolean
}
export interface ProngTool { tool: 'select' | 'place'; d: number; h: number; selected: string[] }
export interface TextTool {
  kind: 'text' | 'logo'; text: string; font: string; contours: number[][] | null; logoName: string; picture: File | null
  size: number; spacing: number; height: number; raised: boolean; even: number; invert: boolean; threshold: number
  selected: string | null; /** letter being adjusted */ letter: number | null
}

export interface Measurement { id: string; a: [number, number, number]; b: [number, number, number]; /** way along the surface */ path?: [number, number, number][]; length?: number }
export interface Preview { meshes: MeshData[]; matrix: number[]; hidden: string[]; key: string; volumeBefore: number | null }
export interface Toast { id: number; kind: 'info' | 'error' | 'ok'; text: string; actions?: { label: string; run: () => void }[] }
export interface JobState { label: string; progress: number; message: string; cancel: (() => void) | null }

export interface PendingImport {
  file: string
  ext: string
  parts: { report: MeshReport; positions: Float32Array; index: Uint32Array }[]
}
export type Dialog =
  | { kind: 'import'; data: PendingImport }
  | { kind: 'export' }
  | { kind: 'exportResult'; file: string; bytes: Uint8Array<ArrayBuffer>; ok: boolean; parts: ExportReport[]; size: number[] }
  | { kind: 'open' }
  | { kind: 'saveAs' }
  | { kind: 'shape' }
  | { kind: 'shortcuts' }

export interface ViewSettings {
  projection: 'perspective' | 'orthographic'
  grid: boolean
  wireframe: boolean
  quality: number            // render scale, relative to the screen
  exposure: number
  environment: number
  keyLight: number
  lightYaw: number           // degrees, relative to the camera
  lightPitch: number
  background: string
}
export const DEFAULT_VIEW: ViewSettings = {
  projection: 'perspective', grid: true, wireframe: false, quality: 1, exposure: 1, environment: 0.42, keyLight: 1.5,
  lightYaw: -50, lightPitch: 42, background: '#2a2d32',
}

interface HistoryEntry { label: string; bytes: number; undo: () => void; redo: () => void; before?: { objects: SceneObject[]; selection: string[] }; time?: number }

interface State {
  objects: SceneObject[]
  selection: string[]
  mode: Mode
  brush: BrushId
  brushes: Record<BrushId, BrushSettings>
  symmetry: SymmetryAxes
  gizmoSpace: 'world' | 'local'
  snap: boolean
  view: ViewSettings
  slice: { axis: 0 | 1 | 2; offset: number; keep: 'both' | 'above' | 'below' }
  boolean: { kind: BooleanKind; keep: boolean; live: boolean }
  teeth: TeethTool
  shell: ShellSettings
  curve: SurfaceCurve | null
  curveTool: CurveTool
  outline: Outline | null
  cut: CutTool
  fit: FitTool
  fitResult: FitResult | null
  undercutResult: UndercutResult | null
  section: SectionTool
  gem: Gem
  seat: Seat
  beads: Beads
  stoneTool: StoneTool
  prongTool: ProngTool
  designTool: DesignTool
  chart: StoneChart | null
  chartOpen: boolean
  textTool: TextTool
  fonts: FontInfo[]
  check: CheckResult | null
  /** solids of texts and logos, by item id */
  shaped: Record<string, Shaped>
  measurements: Measurement[]
  measureSnap: boolean
  measureSurface: boolean
  casting: CastingTool
  castResult: CastingResult | null
  gemstone: GemstoneId
  photo: PhotoSettings
  preview: Preview | null
  /** rigid transform given to the first import, so that later files from the same scan line up */
  placement: number[] | null
  projectName: string | null
  /** increases with every change to the design */
  revision: number
  savedRevision: number
  job: JobState | null
  toasts: Toast[]
  dialog: Dialog | null
  panels: { right: boolean; left: boolean }
  history: { past: HistoryEntry[]; future: HistoryEntry[] }
}

const VIEW_KEY = 'gcad.view'
function loadView(): ViewSettings {
  try { return { ...DEFAULT_VIEW, ...JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') } } catch { return DEFAULT_VIEW }
}

export const useStore = create<State>()(subscribeWithSelector((): State => ({
  objects: [], selection: [], mode: 'select', brush: 'clay',
  brushes: Object.fromEntries(BRUSHES.map((b) => [b, brushDefaults(b)])) as Record<BrushId, BrushSettings>,
  symmetry: [false, false, false], gizmoSpace: 'world', snap: false, view: loadView(),
  slice: { axis: 1, offset: 0, keep: 'both' }, boolean: { kind: 'subtract', keep: true, live: true },
  teeth: { arch: 'upper', sensitivity: 0.5, clean: true, numbering: 'fdi', tool: 'select', radius: 1.5, paint: 'tooth', selected: [], of: null },
  shell: DEFAULT_SHELL, curve: null, outline: null, cut: { shape: 'lasso', keep: 'outside' },
  curveTool: { width: 0.5, height: 0.3, profile: 'flat', place: 'centre', rounding: 0.1, depth: 1.5 },
  fit: { grill: null, scan: null, tilt_front: 0, tilt_side: 0, of: null, show: 'clearance', low: 0.03, high: 0.15, wall: 0.5, grip: 0.12, lift: 0,
    hideScan: false, paint: false, radius: 1.2, relief: 0.05 },
  fitResult: null, undercutResult: null, section: { kind: 'upright', angle: 0, at: [0, 0, 0], clip: true, flip: false },
  gem: GEMS.ideal.gem, seat: DEFAULT_SEAT, beads: DEFAULT_BEADS,
  stoneTool: { tool: 'select', diameter: 1.3, area: 'teeth', pattern: 'grid', margin: 0.2, angle: 0, radius: 2, selected: [], raised: true, gaps: true, smallest: 0.8, thick: true }, designTool: { of: null, picked: [], teeth: {}, spots: {} }, chart: null, chartOpen: false,
  prongTool: { tool: 'place', d: 0.4, h: 0.2, selected: [] },
  textTool: { kind: 'text', text: 'GRAND', font: 'bundled:Anton.ttf', contours: null, logoName: '', picture: null, size: 2, spacing: 0, height: 0.3, raised: true,
    even: 0.4, invert: false, threshold: 0.5, selected: null, letter: null },
  fonts: [], check: null, shaped: {}, measurements: [], measureSnap: false, measureSurface: false, casting: loadWorkshop(), castResult: null, gemstone: 'moissanite', photo: DEFAULT_PHOTO, preview: null, placement: null, projectName: null, revision: 0, savedRevision: 0,
  job: null, toasts: [], dialog: null, panels: { right: true, left: true }, history: { past: [], future: [] },
})))

export const get = useStore.getState
export const set = useStore.setState

export function setView(v: Partial<ViewSettings>) {
  set((s) => ({ view: { ...s.view, ...v } }))
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(get().view)) } catch { /* private mode */ }
}
export const setBrush = (v: Partial<BrushSettings>) =>
  set((s) => ({ brushes: { ...s.brushes, [s.brush]: { ...s.brushes[s.brush], ...v } } }))

// ---- lookups ------------------------------------------------------------------
export const objectById = (id: string) => get().objects.find((o) => o.id === id)
const descendants = (objects: SceneObject[], id: string): SceneObject[] =>
  objects.filter((o) => o.parent === id).flatMap((o) => [o, ...descendants(objects, o.id)])

/** Selected meshes in the order they were selected; a group stands for its contents. */
export function selectedMeshes(s: Pick<State, 'objects' | 'selection'> = get()): (SceneObject & { mesh: MeshData })[] {
  const out = new Map<string, SceneObject & { mesh: MeshData }>()
  for (const id of s.selection) {
    const o = s.objects.find((x) => x.id === id)
    if (!o) continue
    for (const m of o.type === 'group' ? descendants(s.objects, id) : [o]) if (m.mesh) out.set(m.id, m as SceneObject & { mesh: MeshData })
  }
  return [...out.values()]
}
export function chain(objects: SceneObject[], o: SceneObject): SceneObject[] {
  const p = o.parent && objects.find((x) => x.id === o.parent)
  return p ? [o, ...chain(objects, p)] : [o]
}
export const isVisible = (objects: SceneObject[], o: SceneObject) => chain(objects, o).every((x) => x.visible)
export const isLocked = (objects: SceneObject[], o: SceneObject) => chain(objects, o).some((x) => x.locked)
/** The object that sculpting works on. */
export const activeMesh = (s: Pick<State, 'objects' | 'selection'> = get()) => selectedMeshes(s).at(-1) ?? null

// ---- history ------------------------------------------------------------------
const MAX_STEPS = 200
const MAX_BYTES = 700e6

export function push(e: HistoryEntry) {
  set((s) => {
    const past = [...s.history.past, e]
    let bytes = past.reduce((a, b) => a + b.bytes, 0)
    while (past.length > 1 && (past.length > MAX_STEPS || bytes > MAX_BYTES)) bytes -= past.shift()!.bytes
    return { history: { past, future: [] }, revision: s.revision + 1 }
  })
}

/**
 * Change the object list as one undoable step. Meshes are shared between the two versions.
 * merge: a change with the same name just before, such as while dragging a slider, becomes part of this step.
 */
export function commit(label: string, change: (o: SceneObject[]) => SceneObject[], selection?: string[], merge = false) {
  const last = get().history.past.at(-1), join = merge && last?.before && last.label === label && Date.now() - last.time! < 1500 ? last : null
  const objects = change(get().objects)
  const before = join?.before ?? { objects: get().objects, selection: get().selection }
  if (join) set((s) => ({ history: { ...s.history, past: s.history.past.slice(0, -1) } }))
  const after = { objects, selection: (selection ?? before.selection).filter((id) => objects.some((o) => o.id === id)) }
  const kept = new Set(after.objects.map((o) => o.mesh))
  const bytes = before.objects.reduce((a, o) => a + (o.mesh && !kept.has(o.mesh) ? o.mesh.bytes : 0), 0)
  set({ ...after, preview: null, outline: null })
  push({ label, bytes, before, time: Date.now(), undo: () => set({ ...before, preview: null }), redo: () => set({ ...after, preview: null }) })
}

export function commitStroke(label: string, record: StrokeRecord, restore: (r: StrokeRecord, to: 'before' | 'after') => void) {
  push({
    label, bytes: record.vertices.byteLength + record.before.byteLength * 2,
    undo: () => restore(record, 'before'), redo: () => restore(record, 'after'),
  })
}

export function undo() {
  const { past, future } = get().history
  const e = past.at(-1)
  if (!e || get().job) return
  e.undo()
  set((s) => ({ history: { past: past.slice(0, -1), future: [e, ...future] }, revision: s.revision + 1 }))
}
export function redo() {
  const { past, future } = get().history
  const e = future[0]
  if (!e || get().job) return
  e.redo()
  set((s) => ({ history: { past: [...past, e], future: future.slice(1) }, revision: s.revision + 1 }))
}

// ---- messages -----------------------------------------------------------------
let toastId = 1
export function toast(kind: Toast['kind'], text: string, actions?: Toast['actions']) {
  const id = toastId++
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text, actions }] }))
  if (kind !== 'error') setTimeout(() => closeToast(id), actions ? 12000 : 4500)
}
export const closeToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

/** Actions for stones, prongs, text and logos: editing the layout, checking it, and turning it into metal. */
import { Matrix4, Vector3 } from 'three'
import { api, runOp } from './api'
import { encode, isBusy, job, lockedCheck, make, meshAt, newId, patch, uniqueName, update, type MeshObject } from './actions'
import { curvePoints, shellParams } from './dental'
import { gapTo,
  EMPTY, footing, gemGeometry, girdleDepth, axisOf, placeBeads, poseAt, prongRows, resnap, stoneRows, styled,
  type Beads, type BuildReport, type CheckReport, type Gem, type Prong, type Seat, type Setting, type Stone, type Style, type TextItem, type V3,
} from './gems'
import { createMesh } from './meshFactory'
import type { MeshData } from './meshData'
import type { Regions, ShellReport } from './regions'
import { placedGuide } from './ownShell'
import { activeMesh, commit, get, isLocked, isVisible, objectById, set, toast, useStore, type SceneObject, type StoneTool, type TextTool } from './store'

export const setStoneTool = (v: Partial<StoneTool>) => set((s) => ({ stoneTool: { ...s.stoneTool, ...v } }))
export const setTextTool = (v: Partial<TextTool>) => set((s) => ({ textTool: { ...s.textTool, ...v } }))
export const settingOf = (o: SceneObject | null | undefined): Setting => o?.setting ?? EMPTY
export const isLaidOut = (s: Setting | null | undefined) => !!s && !s.done && s.stones.length + s.prongs.length + s.items.length > 0

/** The metal that stones go on, with a message when there is none or it cannot take any. */
export function metal(o: SceneObject | null = activeMesh(), quiet = false): MeshObject | null {
  const say = (t: string, run?: { label: string; run: () => void }) => { if (!quiet) toast('info', t, run && [run]) }
  if (!o?.mesh) { say('Click the metal in the view first.'); return null }
  if (o.regions?.kind === 'teeth') { say(`'${o.name}' is a scan. Stones and text go on the grill.`); return null }
  if (o.setting?.done) { say(`The seats of '${o.name}' are already cut. Change its layout and build it again.`, { label: 'Go to the layout', run: () => backToLayout(o.id) }); return null }
  if (isLocked(get().objects, o)) { if (!quiet) lockedCheck([o]); return null }
  return o as MeshObject
}

const beadsFor = (o: MeshObject, stones: Stone[], b: Beads) => placeBeads(o.mesh, stones, get().seat, b, newId)
/** Change the layout as one undoable step. Automatic beads follow the stones. */
export function editSetting(o: MeshObject, label: string, change: Partial<Setting>, merge = false) {
  const s = get(), next = { ...settingOf(o), ...change }
  if (change.stones && !change.prongs && s.beads.auto) next.prongs = [...next.prongs.filter((p) => !p.auto), ...beadsFor(o, next.stones, s.beads)]
  update(label, [o.id], { setting: next }, merge)
}

// ---- settings ---------------------------------------------------------------------------------
/** Seat, stone and bead settings are part of the design, so changing them renews the automatic beads. */
function change(label: string, v: { gem?: Gem; seat?: Seat; beads?: Beads }) {
  const s = get(), before = { gem: s.gem, seat: s.seat, beads: s.beads }, o = activeMesh()
  set({ ...before, ...v })
  const st = o?.setting
  if (o && st && !st.done && st.stones.length && get().beads.auto && !isLocked(s.objects, o)) {
    const prongs = [...st.prongs.filter((p) => !p.auto), ...beadsFor(o as MeshObject, st.stones, get().beads)]
    update(label, [o.id], { setting: { ...st, prongs } }, true)
  }
}
export const setGem = (v: Partial<Gem>) => change('Stone shape', { gem: { ...get().gem, ...v } })
export const setSeat = (v: Partial<Seat>) => change('Seat settings', { seat: { ...get().seat, ...v } })
export const setBeads = (v: Partial<Beads>) => change('Bead settings', { beads: { ...get().beads, ...v } })
export const setStyle = (style: Style) => {
  const x = styled(style, get().seat, get().beads)
  change('Setting style', { ...x, beads: { ...x.beads, auto: true } })
}

// ---- stones ------------------------------------------------------------------------------------
export function selectedStones(o = activeMesh()) {
  const ids = new Set(get().stoneTool.selected)
  return settingOf(o).stones.filter((s) => ids.has(s.id))
}
export function changeStones(label: string, ids: string[], f: (s: Stone) => Stone) {
  const o = metal()
  if (o) editSetting(o, label, { stones: settingOf(o).stones.map((s) => (ids.includes(s.id) ? f(s) : s)) }, true)
}
export function removeStones(ids: string[]) {
  const o = metal()
  if (!o || !ids.length) return
  editSetting(o, ids.length > 1 ? `Remove ${ids.length} stones` : 'Remove stone', { stones: settingOf(o).stones.filter((s) => !ids.includes(s.id)) })
  setStoneTool({ selected: [] })
}
/** The stones to take away so that every seat left has enough metal under it and beside it. */
export function misfits(o: SceneObject): string[] {
  const c = currentCheck(o), { gem, seat } = get(), all = settingOf(o).stones
  if (!c) return []
  const out = new Set(all.filter((_, i) => c.left[i] < seat.floor - 0.005).map((s) => s.id))
  all.forEach((s, i) => {
    if (!out.has(s.id) && c.between[i] < seat.metal - 0.02 && gapTo(s, all.filter((x) => !out.has(x.id)), gem, seat) < seat.metal - 0.02) out.add(s.id)
  })
  return [...out]
}
const toStones = (a: Float32Array, d: number | Float32Array): Stone[] => Array.from({ length: a.length / 6 }, (_, i) => ({
  id: newId(), p: [a[i * 6], a[i * 6 + 1], a[i * 6 + 2]] as V3, n: [a[i * 6 + 3], a[i * 6 + 4], a[i * 6 + 5]] as V3, d: typeof d === 'number' ? d : Number(d[i].toFixed(3)), tilt: [0, 0] as [number, number], lift: 0 }))

export const PATTERNS: { value: StoneTool['pattern']; label: string; title: string }[] = [
  { value: 'grid', label: 'Grid', title: 'Level rows and straight columns, with beads in every corner between four stones' },
  { value: 'pave', label: 'Offset', title: 'Honeycomb: each stone sits between two of the next row. Holds the most stones' },
  { value: 'rows', label: 'Rows', title: 'Each row is spread from edge to edge by itself' }, { value: 'outline', label: 'Outline', title: 'Rows that follow the shape of the tooth' }]
/** Scan a grill was made from, while it still has its teeth. */
export function scanOf(o: SceneObject | null): MeshObject | null {
  const own = o && placedGuide(o)
  if (own) return own
  const s = o?.regions?.kind === 'shell' ? objectById(o.regions.source) : null
  return s?.mesh && s.regions?.kind === 'teeth' && s.regions.teeth.length ? (s as MeshObject) : null
}
/** Fill all fronts, the clicked area, the masked area or the inside of the curve. */
export async function fillStones(spot?: V3) {
  const o = metal()
  if (!o) return
  const s = get(), t = s.stoneTool, scan = scanOf(o), curve = s.curve?.object === o.id && s.curve.closed ? s.curve : null
  if (t.area === 'curve' && !curve) return toast('info', 'Draw a closed curve on the metal first, with the Curve tool.')
  const area = t.area === 'mask' || t.area === 'curve' ? t.area : scan ? 'teeth' : 'spot'
  if (area === 'spot' && !spot) return toast('info', 'This metal has no scan with marked teeth, so click on the area to fill.')
  const e = encode(area === 'teeth' ? [o, scan!] : [o])
  if (area === 'mask') e.arrays.mask0 = o.mesh.mask
  if (area === 'curve') e.arrays.curve = curvePoints(o.mesh, curve!).slice()
  const old = settingOf(o)
  if (old.stones.length) e.arrays.stones = stoneRows(old.stones)
  const r = await job('Placing stones', (c) => runOp<{ areas: number; main: number; empty: number; bare: number; covered: number }>('stone_fill', { ...e.meta,
    params: { area, spot: spot ?? null, diameter: t.diameter, pattern: t.pattern, margin: t.margin, angle: t.angle, smallest: t.gaps ? Math.min(t.smallest, t.diameter) : null, thick: t.thick, gem: s.gem, seat: s.seat } }, e.arrays, c), [o])
  if (!r) return
  const fresh = toStones(r.arrays.stones as Float32Array, r.arrays.sizes as Float32Array), gone = new Set(r.arrays.gone as Uint32Array)
  editSetting(o, 'Fill with stones', { stones: [...old.stones.filter((_, i) => !gone.has(i)), ...fresh] })
  setStoneTool({ selected: [] })
  const main = r.meta.main, small = fresh.filter((x) => x.d < main - 0.005).length
  toast('ok', `${fresh.length} stones placed${area === 'teeth' && r.meta.areas > 1 ? ` on ${r.meta.areas} teeth` : ''}${small ? `, ${small} of them smaller than ${main.toFixed(2)} mm to close the gaps` : ''}.${
    main < t.diameter - 0.005 ? ` The wall is too thin for ${t.diameter.toFixed(2)} mm stones, so the layout uses ${main.toFixed(2)} mm.` : ''}${
    r.meta.empty ? ` ${r.meta.empty} teeth are too small for these sizes.` : ''}`)
}
export async function rowOnCurve() {
  const o = metal(), { curve, stoneTool: t, gem, seat } = get()
  if (!o) return
  if (curve?.object !== o.id || curve.points.length < 2) return toast('info', 'Draw a curve on this metal first, with the Curve tool.')
  const e = encode([o])
  e.arrays.curve = curvePoints(o.mesh, curve).slice()
  const r = await job('Placing a row', (c) => runOp('stone_row', { ...e.meta, params: { diameter: t.diameter, closed: curve.closed, gem, seat } }, e.arrays, c), [o])
  if (!r) return
  const { freed, stones } = clearOf(settingOf(o).stones, toStones(r.arrays.stones as Float32Array, t.diameter))
  editSetting(o, 'Row of stones', { stones })
  toast('ok', `A row of ${(r.arrays.stones as Float32Array).length / 6} stones.${freed ? ` ${freed} stones in the way were removed.` : ''}`)
}
/** New stones win where they would overlap old ones. */
export function clearOf(old: Stone[], fresh: Stone[]) {
  const { seat } = get(), keep = old.filter((a) => !fresh.some((b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]) < (a.d + b.d) / 2 + seat.extra + seat.metal - 0.01))
  return { freed: old.length - keep.length, stones: [...keep, ...fresh] }
}
export function snapAll() {
  const o = metal()
  if (o) editSetting(o, 'Snap to the surface', resnap(settingOf(o), o.mesh))
}
export function clearStones() {
  const o = metal()
  if (o) editSetting(o, 'Remove all stones', { stones: [], prongs: settingOf(o).prongs.filter((p) => !p.auto) })
  setStoneTool({ selected: [] })
}
/** The stones as an ordinary object, for pictures and for other programs. */
export async function stonesAsObject() {
  const o = activeMesh(), st = settingOf(o)
  if (!o || !st.stones.length) return
  const { gem, seat } = st.done ?? get(), parts = st.stones.map((s) => {
    const n = axisOf(s)
    return gemGeometry(gem).applyMatrix4(poseAt(new Vector3(...s.p).addScaledVector(n, s.lift - girdleDepth(s.d, gem, seat)), n, s.d)).getAttribute('position').array as Float32Array
  })
  const all = new Float32Array(parts.reduce((a, p) => a + p.length, 0))
  parts.reduce((at, p) => { all.set(p, at); return at + p.length }, 0)
  // corners that are the same point become one vertex, so that every stone is a closed solid
  const key = new Map<string, number>(), v: number[] = [], f: number[] = []
  const per = parts[0].length / 3
  for (let i = 0; i < all.length / 3; i++) {
    const p = [all[i * 3], all[i * 3 + 1], all[i * 3 + 2]], k = `${Math.floor(i / per)}:${p.map((x) => x.toFixed(4)).join()}`
    let j = key.get(k)
    if (j === undefined) { key.set(k, (j = v.length / 3)); v.push(...p) }
    f.push(j)
  }
  const tri: number[] = []
  for (let i = 0; i < f.length; i += 3) if (f[i] !== f[i + 1] && f[i + 1] !== f[i + 2] && f[i] !== f[i + 2]) tri.push(f[i], f[i + 1], f[i + 2])
  const mesh = await job('Making the stones', () => createMesh(new Float32Array(v), new Uint32Array(tri)))
  if (!mesh) return
  const made = make({ name: uniqueName(`${o.name} stones`), mesh, matrix: o.matrix, material: 'gem', flat: true })
  commit('Stones as an object', (list) => [...list, made])
  toast('ok', `'${made.name}' was added to the scene. It is for looking at, not for casting.`)
}

// ---- prongs --------------------------------------------------------------------------------------
export function removeProngs(ids: string[]) {
  const o = metal()
  if (!o || !ids.length) return
  editSetting(o, ids.length > 1 ? `Remove ${ids.length} prongs` : 'Remove prong', { prongs: settingOf(o).prongs.filter((p) => !ids.includes(p.id)) })
  keepBeads()
  set((s) => ({ prongTool: { ...s.prongTool, selected: [] } }))
}
/** After a change by hand the automatic beads stay as they are. */
export function keepBeads() { set((s) => ({ beads: { ...s.beads, auto: false } })) }
export function changeProngs(label: string, ids: string[], v: Partial<Prong>) {
  const o = metal()
  if (!o) return
  editSetting(o, label, { prongs: settingOf(o).prongs.map((p) => (ids.includes(p.id) ? { ...p, ...v, auto: false } : p)) }, true)
}
export function autoBeads() {
  const o = metal()
  if (!o) return
  const st = settingOf(o)
  if (!st.stones.length) return toast('info', 'Place stones first.')
  set((s) => ({ beads: { ...s.beads, auto: true, style: s.beads.style === 'none' ? 'shared' : s.beads.style } }))
  editSetting(o, 'Automatic beads', { stones: st.stones })
  toast('ok', `${settingOf(objectById(o.id)).prongs.filter((p) => p.auto).length} beads placed.`)
}
export function clearProngs(which: 'auto' | 'all') {
  const o = metal()
  if (!o) return
  set((s) => ({ beads: { ...s.beads, auto: false } }))
  editSetting(o, 'Remove prongs', { prongs: which === 'all' ? [] : settingOf(o).prongs.filter((p) => !p.auto) })
}

// ---- text and logos --------------------------------------------------------------------------------
export const selectedItem = (o = activeMesh()) => settingOf(o).items.find((x) => x.id === get().textTool.selected) ?? null
export function changeItem(label: string, id: string, v: Partial<TextItem>) {
  const o = metal(), st = settingOf(o)
  if (!o) return
  const items = st.items.map((x) => (x.id === id ? { ...x, ...v } : x))
  update(label, [o.id], { setting: { ...st, items } }, true) // typing and dragging a slider are one step
}
export function placeItem(o: MeshObject, at: Vector3, n: Vector3) {
  const t = get().textTool, f = footing(o.mesh, at, 0.8, n)
  if (t.kind === 'logo' && !t.contours) return toast('info', 'Load an SVG file or a picture first.')
  if (t.kind === 'text' && !t.text.trim()) return toast('info', 'Type some text first.')
  const item: TextItem = { id: newId(), kind: t.kind, name: t.kind === 'logo' ? t.logoName : t.text, text: t.text, font: t.font, contours: t.kind === 'logo' ? t.contours : null,
    size: t.size, spacing: t.spacing, height: t.height, raised: t.raised, angle: 0, even: t.even, p: f.p.toArray(), n: f.n.toArray(), up: [0, 1, 0], letters: {} }
  editSetting(o, t.kind === 'logo' ? 'Place logo' : 'Place text', { items: [...settingOf(o).items, item] })
  setTextTool({ selected: item.id, letter: null })
}
export function removeItem(id: string) {
  const o = metal()
  if (o) editSetting(o, 'Remove text', { items: settingOf(o).items.filter((x) => x.id !== id) })
  setTextTool({ selected: null, letter: null })
}
export async function loadLogo(f: File, invert: boolean, threshold: number) {
  const svg = /\.svg$/i.test(f.name) || f.type === 'image/svg+xml'
  const r = await job(`Reading ${f.name}`, async (c) => {
    if (svg) return runOp<{ contours: number[][] }>('logo_outlines', {}, { file: new Uint8Array(await f.arrayBuffer()) }, c)
    const ink = await inkOf(f, invert, threshold)
    return runOp<{ contours: number[][] }>('logo_outlines', { params: { width: ink.width } }, { ink: ink.data }, c)
  })
  if (!r) return
  const item = selectedItem(), name = f.name.replace(/\.[^.]+$/, '')
  setTextTool({ kind: 'logo', contours: r.meta.contours, logoName: name, picture: svg ? null : f })
  if (item?.kind === 'logo') changeItem('Change logo', item.id, { contours: r.meta.contours, name })
  else toast('ok', `'${f.name}' is ready. Click on the metal to place it.`)
}
/** Dark, or not transparent, parts of a picture as 0..1. */
async function inkOf(f: File, invert: boolean, threshold: number) {
  let bmp: ImageBitmap
  try { bmp = await createImageBitmap(f) } catch { throw new Error(`'${f.name}' could not be read as a picture. Use PNG, JPG or SVG.`) }
  const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas')
  c.width = Math.max(2, Math.round(bmp.width * k)); c.height = Math.max(2, Math.round(bmp.height * k))
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.drawImage(bmp, 0, 0, c.width, c.height)
  const px = x.getImageData(0, 0, c.width, c.height).data, data = new Float32Array(c.width * c.height)
  let clear = 0
  for (let i = 3; i < px.length; i += 4) if (px[i] < 128) clear++
  const shape = clear > data.length * 0.02 // a picture with a transparent background uses its shape
  for (let i = 0; i < data.length; i++) {
    const a = px[i * 4 + 3] / 255, dark = 1 - (0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2]) / 255
    const v = shape ? a : dark
    data[i] = Math.min(1, Math.max(0, ((invert ? 1 - v : v) - threshold) * 4 + 0.5))
  }
  return { width: c.width, data }
}
export interface FontInfo { id: string; name: string; source: 'bundled' | 'own' | 'system' }
export async function loadFonts() {
  try { set({ fonts: await api.fonts() }) } catch (e) { toast('error', (e as Error).message) }
}
export async function addFont(f: File) {
  const r = await job(`Adding ${f.name}`, async () => api.addFont(f.name, await f.arrayBuffer()))
  if (!r) return
  await loadFonts()
  const item = selectedItem()
  setTextTool({ font: r.id })
  if (item?.kind === 'text') changeItem('Font', item.id, { font: r.id })
}

// ---- what is computed in the background ------------------------------------------------------------
export interface Shaped {
  item: TextItem; mesh: MeshData; positions: Float32Array | null; index: Uint32Array | null; error: string | null
  letters: { name: string; box: V3[] }[]; width: number; height: number; thinnest: number; stretch: number; wall: number | null
}
export interface CheckResult { id: string; mesh: MeshData; shape: number; stones: Stone[]; gem: Gem; seat: Seat; left: Float32Array; between: Float32Array; report: CheckReport }
export function currentCheck(o: SceneObject | null = activeMesh()): CheckResult | null {
  const { check: c, gem, seat } = get()
  return c && o?.mesh === c.mesh && c.shape === o.mesh.shapeVersion && c.stones === settingOf(o).stones && c.gem === gem && c.seat === seat ? c : null
}
/** The parts of an item that decide its shape. */
const shapeKey = ({ name: _, ...x }: TextItem) => JSON.stringify(x)
export function shapedOf(o: SceneObject, x: TextItem): Shaped | null {
  const r = get().shaped[x.id]
  return r && r.mesh === o.mesh && (r.item === x || shapeKey(r.item) === shapeKey(x)) ? r : null
}
let working = false, again = false
async function refresh() {
  if (working || isBusy()) { again = true; return }
  working = true
  again = false
  try {
    const { objects } = get()
    for (const o of objects) {
      if (!o.mesh || !o.setting || o.setting.done || !isVisible(objects, o)) continue
      for (const item of o.setting.items) {
        if (shapedOf(o, item) || isBusy()) continue
        const e = encode([o as MeshObject]), mesh = o.mesh
        let r: Shaped
        try {
          const x = await runOp<Omit<Shaped, 'item' | 'mesh' | 'positions' | 'index' | 'error'>>('lettering', { ...e.meta, params: { item } }, e.arrays)
          r = { ...x.meta, item, mesh, positions: x.arrays.v0 as Float32Array, index: x.arrays.f0 as Uint32Array, error: null }
        } catch (err) {
          r = { item, mesh, positions: null, index: null, error: (err as Error).message, letters: [], width: 0, height: 0, thinnest: 9, stretch: 0, wall: null }
        }
        set((s) => ({ shaped: { ...s.shaped, [item.id]: r } }))
      }
    }
    const o = activeMesh(), { gem, seat, mode } = get()
    if (o?.setting?.stones.length && !o.setting.done && (mode === 'stones' || mode === 'prongs') && !currentCheck(o) && !isBusy()) {
      const stones = o.setting.stones, mesh = o.mesh, shape = mesh.shapeVersion, e = encode([o])
      e.arrays.stones = stoneRows(stones)
      const r = await runOp<CheckReport>('stone_check', { ...e.meta, params: { gem, seat } }, e.arrays)
      set({ check: { id: o.id, mesh, shape, stones, gem, seat, left: r.arrays.left as Float32Array, between: r.arrays.between as Float32Array, report: r.meta } })
    }
  } catch (e) { console.warn('The background check stopped', e) } finally {
    working = false
    if (again) later()
  }
}
let timer = 0
const later = () => { clearTimeout(timer); timer = window.setTimeout(() => void refresh(), 450) }
/** Keep letter previews and the seat check up to date while the design changes. */
export function startJewelry() {
  const stop = [useStore.subscribe((s) => s.objects, later), useStore.subscribe((s) => s.seat, later), useStore.subscribe((s) => s.gem, later),
    useStore.subscribe((s) => s.mode, later), useStore.subscribe((s) => s.selection, later), useStore.subscribe((s) => s.job, (j) => { if (!j && again) later() })]
  return () => { stop.forEach((f) => f()); clearTimeout(timer) }
}

// ---- into metal ---------------------------------------------------------------------------------------
/** Join prongs and raised letters with a copy of the metal and cut the seats. The layout stays as it is, hidden. */
export async function buildSetting() {
  const o = metal()
  if (!o) return
  const st = settingOf(o), { gem, seat, beads } = get()
  if (!isLaidOut(st)) return toast('info', 'Place a stone, a prong or a text first.')
  const bad = st.items.map((x) => shapedOf(o, x)).find((x) => x?.error)
  if (bad) return toast('error', `${bad.item.name}: ${bad.error}`)
  const e = encode([o])
  if (st.stones.length) e.arrays.stones = stoneRows(st.stones)
  if (st.prongs.length) e.arrays.prongs = prongRows(st.prongs)
  const r = await job('Building the metal', async (c) => {
    const x = await runOp<{ report: BuildReport }>('set_jewelry', { ...e.meta, params: { gem, seat, prong: { shape: beads.shape, taper: beads.taper, root: beads.root }, items: st.items } }, e.arrays, c)
    c.onProgress(1, 'Preparing the view')
    return { report: x.meta.report, mesh: await meshAt(x.arrays, 0) }
  }, [o])
  if (!r) return
  const old = get().objects.find((x) => x.setting?.done?.from === o.id && x.mesh?.version === 0 && !x.locked)
  const g = o.regions
  const regions: Regions | null = g?.kind === 'shell' ? { ...g, report: g.report && { ...g.report, wall_min: undefined, wall_typical: undefined, volume_mm3: r.report.volume, pieces: r.report.pieces } } : null
  const made = make({ name: old?.name ?? uniqueName(`${o.name} set`), mesh: r.mesh, matrix: o.matrix, material: o.material, finish: o.finish, regions, parent: o.parent,
    setting: { ...st, done: { from: o.id, report: r.report, gem, seat, beads } } })
  commit('Build the metal', (list) => [...patch([o.id], { visible: false })(list.filter((x) => x.id !== old?.id)), made], [made.id])
  const c = r.report.check, cuts = c ? c.through + c.thin : 0
  if (!r.report.watertight || r.report.pieces > r.report.pieces_before) toast('error', `The metal now has ${r.report.pieces} separate pieces. Undo, and move the stones that cut it apart.`)
  else if (cuts) toast('info', `'${made.name}' is built, but ${c!.through ? `${c!.through} seats go right through the metal` : `${cuts} seats leave too little metal`}. It is closed for export, not ready for casting.`)
  else toast('ok', `'${made.name}' is built. The layout is kept, hidden, under '${o.name}'.`)
}
export function backToLayout(id: string) {
  const o = objectById(id), from = o?.setting?.done && objectById(o.setting.done.from)
  if (!from) return toast('info', 'The layout of this object was deleted. Undo can bring it back.')
  commit('Back to the layout', (list) => patch([from.id], { visible: true })(patch([id], { visible: false })(list)), [from.id])
}

/** Build the grill again from its scan with a thicker wall, and carry the layout over. */
export async function thickenGrill(thickness: number) {
  const o = metal(), scan = scanOf(o)
  if (!o || o.regions?.kind !== 'shell') return
  if (o.design) return toast('info', 'Thicken the plain grill, then make the design again.')
  const { settings, covered } = o.regions
  if (!scan || !settings || !covered?.length) return toast('info', 'This grill was not made here from a scan. Thicken it with Hollow or thicken under Object, or use smaller stones.')
  if (o.mesh.version > 0 && !confirm('The outside of this grill was sculpted. Building it again loses that. Go on?')) return
  const s = { ...settings, thickness, connector: Math.max(settings.connector, thickness) }, e = encode([scan])
  const r = await job('Building a thicker grill', async (c) => {
    const x = await runOp<{ report: ShellReport; direction: number[] }>('grill_shell', { ...e.meta, params: shellParams(scan, s, covered) }, e.arrays, c)
    // keep the grill's own origin, so that nothing else has to move
    const m = new Matrix4().fromArray(o.matrix).invert(), v = x.arrays.v0 as Float32Array, q = new Vector3()
    for (let i = 0; i < v.length; i += 3) q.fromArray(v, i).applyMatrix4(m).toArray(v, i)
    return { ...x.meta, mesh: await createMesh(v, x.arrays.f0 as Uint32Array, undefined, x.arrays.labels0 as Uint8Array) }
  }, [scan])
  if (!r) return
  const st = settingOf(o), at = resnap(st, r.mesh), { beads } = get()
  if (beads.auto) at.prongs = [...at.prongs.filter((p) => !p.auto), ...placeBeads(r.mesh, at.stones, get().seat, beads, newId)]
  update('Thicker grill', [o.id], { mesh: r.mesh, regions: { ...o.regions, report: r.report, settings: s }, setting: at })
  set((x) => ({ shell: { ...x.shell, thickness: s.thickness, connector: s.connector } }))
  toast('ok', `The grill is now ${thickness.toFixed(2)} mm thick. Check the bite: it stands ${(thickness - settings.thickness).toFixed(2)} mm further out.${at.stones.length ? ' The stones moved with it; fill again for even rows.' : ''}`)
}

/** Let the outside of a shell from another program grow; the side that faces the teeth stays as it was made. */
export async function growShell(by: number) {
  const o = metal()
  if (!o || o.regions?.kind !== 'shell') return
  if (o.design) return toast('info', 'Thicken the plain shell, then make the design again.')
  const e = encode([o])
  const r = await job('Thickening the outside', async (c) => {
    const x = await runOp<{ wall: number; volume: number }>('shell_thicker', { ...e.meta, params: { by } }, e.arrays, c)
    c.onProgress(1, 'Preparing the view')
    return { ...x.meta, mesh: await meshAt(x.arrays, 0) }
  }, [o])
  if (!r) return
  const st = settingOf(o), at = resnap(st, r.mesh), { beads } = get()
  if (beads.auto) at.prongs = [...at.prongs.filter((p) => !p.auto), ...placeBeads(r.mesh, at.stones, get().seat, beads, newId)]
  update('Thicker shell', [o.id], { mesh: r.mesh, setting: at })
  toast('ok', `The wall is now mostly ${r.wall.toFixed(2)} mm thick. The inside did not move; the outside stands up to ${by.toFixed(2)} mm further out, so check the bite.${at.stones.length ? ' The stones moved with it; fill again for even rows.' : ''}`)
}

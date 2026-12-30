import { useEffect, useRef, useState, type ReactNode } from 'react'
import { addSample, addShape, download, exportObjects, finishImport, type ImportOptions } from '../core/actions'
import { api, type AutosaveInfo, type ProjectInfo } from '../core/api'
import { MATERIALS, type MaterialId } from '../core/materials'
import { openProject, recoverAutosave, saveProject } from '../core/project'
import { selectedMeshes, set, useStore, type Dialog, type PendingImport } from '../core/store'
import { count, mm, NumberField, Row, Segmented, Toggle } from './controls'
import { Report } from './Report'
import { confirmDiscard } from './TopBar'

const close = () => set({ dialog: null })

function Modal({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className={wide ? 'wide' : ''} onCancel={(e) => { e.preventDefault(); close() }} aria-label={title}><h2>{title}</h2>{children}</dialog>
}

export function Dialogs() {
  const d = useStore((s) => s.dialog)
  switch (d?.kind) {
    case 'import': return <ImportDialog p={d.data} />
    case 'export': return <ExportDialog />
    case 'exportResult': return <ExportResult d={d} />
    case 'open': return <OpenDialog />
    case 'saveAs': return <SaveDialog />
    case 'shape': return <ShapeDialog />
    case 'shortcuts': return <Shortcuts />
    default: return null
  }
}

const UNITS = [{ value: 1, label: 'Millimetres' }, { value: 10, label: 'Centimetres' }, { value: 25.4, label: 'Inches' }, { value: 1000, label: 'Metres' }]

function ImportDialog({ p }: { p: PendingImport }) {
  const placement = useStore((s) => s.placement), hasObjects = useStore((s) => s.objects.length > 0)
  const lo = [0, 1, 2].map((k) => Math.min(...p.parts.map((x) => x.report.min[k])))
  const hi = [0, 1, 2].map((k) => Math.max(...p.parts.map((x) => x.report.max[k])))
  const size = hi.map((x, k) => x - lo[k]), biggest = Math.max(...size)
  // GLB files are in metres by definition; otherwise guess from what a jaw or grill can measure
  const guess = p.ext.startsWith('gl') && biggest < 1 ? 1000 : biggest < 0.3 ? 1000 : biggest < 4 ? 25.4 : 1
  const [scale, setScale] = useState(guess)
  const [o, setO] = useState<Omit<ImportOptions, 'scale'>>({
    shell: p.parts.every((x) => x.report.watertight) && biggest * guess < 90, place: hasObjects && placement ? 'aligned' : 'centre', orient: false, repair: false,
    debris: p.parts.some((x) => x.report.components > 1 && !x.report.watertight),
    material: p.parts.some((x) => !x.report.watertight) ? 'stone' : 'yellow' })
  const patch = (v: Partial<typeof o>) => setO({ ...o, ...v })
  const sum = (f: (r: (typeof p.parts)[0]['report']) => number) => p.parts.reduce((a, x) => a + f(x.report), 0)
  const real = size.map((x) => x * scale), big = Math.max(...real)
  const holes = sum((r) => r.holes), bad = sum((r) => r.nonmanifold_edges + r.flipped_edges), pieces = sum((r) => r.components)
  return (
    <Modal title={`Import ${p.file}`}>
      <h4>What is it?</h4>
      <Segmented label="Kind of object" value={o.shell ? 'shell' : 'scan'} onChange={(k) => patch(k === 'shell' ? { shell: true, material: 'yellow' } : { shell: false, material: p.parts.some((x) => !x.report.watertight) ? 'stone' : o.material })}
        options={[{ value: 'shell', label: 'My own grill shell', title: 'Made in Nomad or another program' }, { value: 'scan', label: 'A scan or another model' }]} />
      {o.shell && <p className="hint">Your shape stays as it is. The app finds the inside and the teeth, so that stones, the 2D chart and designs work without a scan or a gum line.</p>}
      <h4>Which unit was the file made in?</h4>
      <Segmented label="Unit" value={scale} onChange={setScale} options={UNITS} />
      <p className={`big-size ${big > 200 || big < 1.5 ? 'warn' : ''}`}>{real.map((x) => mm(x)).join(' × ')} mm</p>
      <p className="hint">{big > 200 ? 'That is larger than a jaw. Another unit is more likely, or the file contains stray parts.'
        : big < 1.5 ? 'That is smaller than a tooth. Another unit is more likely.'
          : 'STL files do not store a unit, so check that this size makes sense. A full arch is about 60 to 80 mm wide.'}</p>
      <h4>What was found</h4>
      <ul className="found">
        <li>{count(sum((r) => r.triangles))} triangles{p.parts.length > 1 ? ` in ${p.parts.length} parts` : ''}</li>
        <li>{holes ? `Open surface with ${holes} hole${holes > 1 ? 's' : ''}. Normal for a scan; it must be closed before Booleans.` : 'Closed surface'}</li>
        {pieces > p.parts.length && <li>{pieces} disconnected pieces, which may be scanner debris</li>}
        {bad > 0 && <li>{bad.toLocaleString('en-US')} damaged edges. Repair is recommended.</li>}
      </ul>
      <h4>Placement</h4>
      <Segmented label="Placement" value={o.place} onChange={(place) => patch({ place })} options={[
        { value: 'centre', label: 'Centre it' },
        ...(placement ? [{ value: 'aligned' as const, label: 'Match first import', title: 'Files exported from the same scan stay lined up with each other' }] : []),
        { value: 'keep', label: 'Keep file position' }]} />
      {o.place !== 'aligned' && <Toggle label={o.shell ? 'Turn it the right way up automatically' : 'Lay the arch flat automatically'} checked={o.orient} onChange={(orient) => patch({ orient })} />}
      {!o.shell && pieces > p.parts.length && <Toggle label="Remove small loose pieces" checked={o.debris} onChange={(debris) => patch({ debris })} title="Pieces with less than 2 % of the surface of the largest one" />}
      {!o.shell && <Toggle label="Repair on import (closes all holes)" checked={o.repair} onChange={(repair) => patch({ repair })} />}
      <Row label="Show as"><select aria-label="Material" value={o.material} onChange={(e) => patch({ material: e.target.value as MaterialId })}>
        {Object.entries(MATERIALS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}</select></Row>
      <footer><button onClick={close}>Cancel</button><button className="primary" autoFocus onClick={() => void finishImport(p, { ...o, scale })}>Import</button></footer>
    </Modal>
  )
}

function ExportDialog() {
  const selected = useStore((s) => selectedMeshes(s).length), moved = useStore((s) => !!s.placement)
  const [scope, setScope] = useState<'selected' | 'visible'>(selected ? 'selected' : 'visible')
  const [format, setFormat] = useState<'stl' | 'obj' | 'ply'>('stl'), [original, setOriginal] = useState(false)
  return (
    <Modal title="Export">
      <Segmented label="Objects" value={scope} onChange={setScope} options={[
        ...(selected ? [{ value: 'selected' as const, label: `Selected (${selected})` }] : []), { value: 'visible' as const, label: 'Everything visible' }]} />
      <Segmented label="Format" value={format} onChange={setFormat} options={[{ value: 'stl', label: 'STL' }, { value: 'obj', label: 'OBJ' }, { value: 'ply', label: 'PLY' }]} />
      {moved && <Toggle label="Use the position of the original scan" checked={original} onChange={setOriginal} title="Undoes the centring done on import, so the file lines up with the original scan in other software" />}
      <p className="hint">The file is in millimetres. Each object is checked for holes, non-manifold edges and self-intersections first. On a large scan this can take half a minute.</p>
      <footer><button onClick={close}>Cancel</button><button className="primary" onClick={() => { close(); void exportObjects({ scope, format, original }) }}>Check and export</button></footer>
    </Modal>
  )
}

function ExportResult({ d }: { d: Extract<Dialog, { kind: 'exportResult' }> }) {
  return (
    <Modal title={d.ok ? 'Ready to save' : 'Check these problems first'}>
      <div className="reports">{d.parts.map((r, i) => <Report key={i} r={r} name={r.name} />)}</div>
      {d.parts.length > 1 && <p className="hint">Objects are exported as separate solids in one file. Where they overlap, join them with a Boolean union before casting.</p>}
      <p className="hint">These checks cover the mesh only. They do not replace test fitting the printed or cast piece.</p>
      <footer><button onClick={close}>Close</button><button className={d.ok ? 'primary' : ''} onClick={() => { download(d.file, d.bytes); close() }}>{d.ok ? `Save ${d.file}` : 'Save anyway'}</button></footer>
    </Modal>
  )
}

function OpenDialog() {
  const [data, setData] = useState<{ projects: ProjectInfo[]; autosave: AutosaveInfo | null } | null>(null), [error, setError] = useState('')
  const load = () => void api.projects().then(setData, (e) => setError(e.message))
  useEffect(load, [])
  return (
    <Modal title="Open project">
      {error && <p className="error">{error}</p>}
      {data?.autosave && <div className="notice">Recovery copy of {data.autosave.project ?? 'an untitled project'} from {new Date(data.autosave.modified * 1000).toLocaleString()}.
        <button onClick={() => { if (confirmDiscard()) { close(); void recoverAutosave() } }}>Recover</button></div>}
      {data && !data.projects.length && <p className="empty">No saved projects yet.</p>}
      <ul className="projects">{data?.projects.map((p) => <li key={p.name}>
        <button className="project-open" onClick={() => { if (confirmDiscard()) { close(); void openProject(p.name) } }}><b>{p.name}</b>
          <span>{new Date(p.modified * 1000).toLocaleString()} · {(p.bytes / 1e6).toFixed(1)} MB</span></button>
        <button className="icon mini" aria-label={`Delete ${p.name}`} onClick={() => { if (confirm(`Delete the project '${p.name}' from this computer? This cannot be undone.`)) void api.remove(p.name).then(load, (e) => setError(e.message)) }}>×</button></li>)}</ul>
      <footer><button onClick={close}>Close</button></footer>
    </Modal>
  )
}

function SaveDialog() {
  const [name, setName] = useState(''), [taken, setTaken] = useState<string[]>([])
  useEffect(() => void api.projects().then((d) => setTaken(d.projects.map((p) => p.name.toLowerCase())), () => {}), [])
  const exists = taken.includes(name.trim().toLowerCase())
  return (
    <Modal title="Save project">
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void saveProject(name.trim()) }}>
        <input className="text" autoFocus placeholder="Project name" aria-label="Project name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        {exists && <p className="error">A project with this name exists and will be replaced.</p>}
        <footer><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={!name.trim()}>{exists ? 'Replace' : 'Save'}</button></footer>
      </form>
    </Modal>
  )
}

const SHAPES = {
  cube: { label: 'Cube', fields: { width: ['Width', 10], height: ['Height', 10], depth: ['Depth', 10] } },
  sphere: { label: 'Sphere', fields: { diameter: ['Diameter', 10] } },
  cylinder: { label: 'Cylinder', fields: { diameter: ['Diameter', 5], height: ['Height', 10] } },
  cone: { label: 'Cone', fields: { diameter: ['Base diameter', 5], top_diameter: ['Top diameter', 0], height: ['Height', 8] } },
} as const
type Shape = keyof typeof SHAPES

function ShapeDialog() {
  const [kind, setKind] = useState<Shape>('cube'), [values, setValues] = useState<Record<string, number>>({}), [segments, setSegments] = useState(96)
  const fields = Object.entries(SHAPES[kind].fields) as [string, readonly [string, number]][]
  const v = (k: string, d: number) => values[`${kind}.${k}`] ?? d
  return (
    <Modal title="Add a shape">
      <Segmented label="Shape" value={kind} onChange={setKind} options={(Object.keys(SHAPES) as Shape[]).map((k) => ({ value: k, label: SHAPES[k].label }))} />
      {fields.map(([k, [label, d]]) => <Row key={kind + k} label={label}><NumberField label={label} unit="mm" min={k === 'top_diameter' ? 0 : 0.01} max={500} value={v(k, d)} onCommit={(x) => setValues({ ...values, [`${kind}.${k}`]: x })} /></Row>)}
      {kind !== 'cube' && <Row label="Sides"><NumberField label="Sides" digits={0} min={3} max={512} value={segments} onCommit={setSegments} /></Row>}
      <footer><button onClick={() => { close(); void addSample() }} title="A synthetic 12-tooth arch for practice">Sample dental arch</button><span className="push" /><button onClick={close}>Cancel</button>
        <button className="primary" autoFocus onClick={() => { close(); void addShape({ kind, segments, ...Object.fromEntries(fields.map(([k, [, d]]) => [k, v(k, d)])) }, SHAPES[kind].label) }}>Add</button></footer>
    </Modal>
  )
}

const KEYS: [string, [string, string][]][] = [
  ['View', [['Right-drag, Alt+drag, or drag empty space', 'Orbit'], ['Middle-drag, Shift+right-drag', 'Pan'], ['Wheel', 'Zoom to the pointer'], ['Two fingers', 'Pan and zoom'], ['Double-click', 'Centre on a point'],
    ['F', 'Fit the selection'], ['1 2 3 4 5 6', 'Front, back, left, right, top, bottom'], ['O', 'Perspective or orthographic'], ['Tab', 'Hide or show the panels'], ['F11', 'Full screen']]],
  ['Tools', [['Q W E R', 'Select, move, rotate, scale'], ['S', 'Sculpt with the last brush'], ['M  B  X  K', 'Measure, boolean, slice, drawn cut'], ['T  G  C', 'Teeth, grill, surface curve'], ['J  V', 'Fit check, cross-section'], ['Y  D  P  L', 'Tooth design, stones, prongs, text and logos'], ['N  U', 'Casting, photo'], ['Enter', 'Finish a drawn polygon'], ['A', 'Add a shape'], ['Esc', 'Cancel or back to Select']]],
  ['Sculpting', [['[  ]', 'Smaller or larger brush'], ['Shift', 'Smooth while held'], ['Ctrl', 'Invert while held'], ['Second finger', 'Cancels the stroke and moves the view']]],
  ['Stones', [['[  ]', 'Smaller or larger paint brush'], ['Shift+click', 'Select more'], ['Ctrl+A', 'Select all stones or prongs'], ['Ctrl while painting', 'Erase'], ['Del', 'Remove the selected stones, prongs or text']]],
  ['Editing', [['Ctrl+Z, Ctrl+Shift+Z', 'Undo, redo'], ['Ctrl+D, Del', 'Duplicate, delete'], ['Ctrl+G, Ctrl+Shift+G', 'Group, ungroup'], ['H  I', 'Hide, isolate'], ['Ctrl+S  O  I  E', 'Save, open, import, export']]],
]
function Shortcuts() {
  return <Modal title="Keyboard, mouse and touch" wide><div className="keys">{KEYS.map(([t, rows]) => <div key={t}><h4>{t}</h4><dl>{rows.map(([k, d]) => <div key={k}><dt>{k}</dt><dd>{d}</dd></div>)}</dl></div>)}</div>
    <footer><button className="primary" onClick={close}>Close</button></footer></Modal>
}

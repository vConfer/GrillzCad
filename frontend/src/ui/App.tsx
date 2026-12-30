import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { addSample } from '../core/actions'
import { api, type AutosaveInfo } from '../core/api'
import { startJewelry } from '../core/jewelry'
import { isDirty, recoverAutosave, startAutosave } from '../core/project'
import { closeToast, selectedMeshes, set, useStore } from '../core/store'
import { setViewport, viewport } from '../viewport/instance'
import { Viewport } from '../viewport/Viewport'
import { count, mm } from './controls'
import { Dialogs } from './Dialogs'
import { LeftBar } from './LeftBar'
import { ObjectPanel } from './ObjectPanel'
import { StoneChartPanel } from './StoneChart'
import { ScenePanel } from './ScenePanel'
import { onKey } from './shortcuts'
import { ToolPanel } from './ToolPanel'
import { chooseFile, openFiles, TopBar } from './TopBar'
import { ViewCube } from './ViewCube'

export function App() {
  const panels = useStore((s) => s.panels)
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (isDirty()) e.preventDefault() }
    const here = new EventSource('/api/window') // the desktop program ends when no page is open
    addEventListener('keydown', onKey)
    addEventListener('beforeunload', warn)
    const stop = startAutosave(() => viewport()?.idle ?? true), still = startJewelry()
    return () => { here.close(); still(); removeEventListener('keydown', onKey); removeEventListener('beforeunload', warn); stop() }
  }, [])
  return (
    <div className={`app ${panels.left ? '' : 'no-left'} ${panels.right ? '' : 'no-right'}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void openFiles([...e.dataTransfer.files]) } }}>
      <TopBar />
      {panels.left && <LeftBar />}
      <Center />
      {panels.right && <RightBar />}
      <StatusBar />
      <Dialogs />
    </div>
  )
}

function Center() {
  const chart = useStore((s) => s.chartOpen && (s.mode === 'stones' || s.mode === 'prongs'))
  const was = useRef(chart)
  useEffect(() => { if (was.current !== chart) { was.current = chart; requestAnimationFrame(() => requestAnimationFrame(() => viewport()?.focus())) } }, [chart]) // the view above it has another shape
  return <div className={`center ${chart ? 'with-chart' : ''}`}><Stage />{chart && <StoneChartPanel />}</div>
}

function RightBar() {
  const ref = useRef<HTMLElement>(null), tool = useStore((s) => (s.mode === 'sculpt' ? s.brush : s.mode))
  useEffect(() => { ref.current!.scrollTop = 0 }, [tool]) // the settings of a new tool are at the top
  return <aside ref={ref} className="rightbar" aria-label="Settings"><ToolPanel /><ScenePanel /><ObjectPanel /></aside>
}

function Stage() {
  const canvas = useRef<HTMLCanvasElement>(null), labels = useRef<HTMLDivElement>(null), sketch = useRef<SVGPathElement>(null), frame = useRef<HTMLDivElement>(null), photo = useStore((s) => s.mode === 'photo')
  useStore((s) => s.photo)
  const empty = useStore((s) => !s.objects.length), [failed, setFailed] = useState('')
  useEffect(() => {
    let v: Viewport
    try { v = new Viewport(canvas.current!) } catch (e) { setFailed(String(e)); return }
    setViewport(v)
    v.onFrame = () => {
      const el = labels.current
      if (!el) return
      const f = v.photoFrame()
      if (f && frame.current) Object.assign(frame.current.style, { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w}px`, height: `${f.h}px` })
      const s = v.sketchPoints()
      sketch.current?.setAttribute('d', s?.points.length ? `M${s.points.map((p) => p.map((x) => x.toFixed(1)).join(' ')).join('L')}${s.closed ? 'Z' : ''}` : '')
      const list = [...v.measureLabels().map((m) => ({ ...m, text: `${mm(m.mm)} mm`, kind: 'measure-label' })),
        ...v.toothLabels().map((t) => ({ ...t, kind: `tooth-label ${t.picked ? 'on' : ''}` }))]
      while (el.children.length > list.length) el.lastChild!.remove()
      list.forEach((m, i) => {
        const d = (el.children[i] ?? el.appendChild(document.createElement('div'))) as HTMLElement
        d.className = m.kind
        if (d.textContent !== m.text) d.textContent = m.text
        d.style.transform = `translate(${m.x}px, ${m.y}px) translate(-50%, ${m.kind === 'measure-label' ? -130 : -50}%)`
      })
    }
    return () => { v.dispose(); setViewport(null) }
  }, [])
  return (
    <main className="stage">
      <canvas ref={canvas} aria-label="3D view" />
      <svg className="sketch" aria-hidden="true"><path ref={sketch} /></svg>
      <div ref={labels} className="labels" />
      {photo && <div ref={frame} className="photo-frame" aria-hidden="true" />}
      <ViewCube />
      {failed && <div className="welcome"><h1>3D graphics are not available</h1><p>This browser could not start WebGL. Update the graphics driver or turn on hardware acceleration in the browser settings.</p><code>{failed}</code></div>}
      {empty && !failed && <Welcome />}
      <Toasts />
    </main>
  )
}

function Welcome() {
  const [auto, setAuto] = useState<AutosaveInfo | null>(null), [offline, setOffline] = useState('')
  const busy = useStore((s) => !!s.job)
  useEffect(() => void api.projects().then((d) => setAuto(d.autosave), (e) => setOffline(e.message)), [])
  if (busy) return null
  return (
    <div className="welcome">
      <h1>Start with a scan or a grill</h1>
      <p>Drop an STL, OBJ, PLY or GLB file here.</p>
      <div className="buttons"><button className="primary" onClick={chooseFile}>Import a file</button>
        <button onClick={() => set({ dialog: { kind: 'open' } })}>Open a project</button><button onClick={() => void addSample()}>Try the sample arch</button></div>
      {offline && <p className="error">{offline}</p>}
      {auto && <div className="notice">Unsaved work from {new Date(auto.modified * 1000).toLocaleString()} was found{auto.project ? ` (${auto.project})` : ''}.
        <span className="notice-actions"><button onClick={() => void recoverAutosave()}>Recover it</button><button onClick={() => void api.dropAutosave().then(() => setAuto(null))}>Discard</button></span></div>}
    </div>
  )
}

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return <div className="toasts" role="status">{toasts.map((t) => (
    <div key={t.id} className={`toast ${t.kind}`}><p>{t.text}</p>
      {t.actions && <div className="buttons">{t.actions.map((a) => <button key={a.label} onClick={() => { closeToast(t.id); a.run() }}>{a.label}</button>)}</div>}
      <button className="icon mini" onClick={() => closeToast(t.id)} aria-label="Dismiss"><X size={14} /></button></div>))}</div>
}

function StatusBar() {
  const job = useStore((s) => s.job), objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), view = useStore((s) => s.view)
  useStore((s) => s.revision)
  const sel = selectedMeshes({ objects, selection }), one = sel.length === 1 ? sel[0] : null
  const size = one?.mesh.geometry.boundingBox
  const total = (list: typeof objects) => list.reduce((a, o) => a + (o.mesh?.triangleCount ?? 0), 0)
  return (
    <footer className="statusbar">
      <span>{one && size ? `${one.name}: ${mm(size.max.x - size.min.x)} × ${mm(size.max.y - size.min.y)} × ${mm(size.max.z - size.min.z)} mm` : sel.length ? `${sel.length} objects selected` : 'Nothing selected'}</span>
      <span>{count(total(objects))} triangles{sel.length > 0 && ` · ${count(total(sel))} selected`}</span>
      <span className="hide-small">{view.projection === 'perspective' ? 'Perspective' : 'Orthographic'} · mm</span>
      <div className="job" role="status">{job ? <>
        <span>{job.label}{job.message && job.message !== 'Waiting' ? `: ${job.message.toLowerCase()}` : ''}</span>
        <progress value={job.progress || undefined} aria-label="Progress" />
        {job.cancel && <button onClick={job.cancel}>Cancel</button>}</> : <span>Ready</span>}</div>
    </footer>
  )
}

import { Box, Download, FilePlus2, FolderOpen, Keyboard, Maximize, PanelRight, Redo2, Save, SlidersHorizontal, Undo2, Upload, Camera } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { download, importFile } from '../core/actions'
import { isDirty, newProject, openFile, saveProject } from '../core/project'
import { DEFAULT_VIEW, redo, set, setView, undo, useStore } from '../core/store'
import { viewport } from '../viewport/instance'
import { Segmented, Slider, Toggle } from './controls'

export const ACCEPT = '.stl,.obj,.ply,.glb,.gltf,.gcad'

export async function openFiles(files: Iterable<File>) {
  for (const f of files) {
    if (f.name.toLowerCase().endsWith('.gcad')) { if (confirmDiscard()) await openFile(f); return }
    await importFile(f)
    // the import dialog handles one file at a time
    while (useStore.getState().dialog?.kind === 'import' || useStore.getState().job) await new Promise((r) => setTimeout(r, 150))
  }
}
export const confirmDiscard = () => !isDirty() || window.confirm('The current project has unsaved changes. Continue without saving?')

export function chooseFile() {
  const i = document.createElement('input')
  i.type = 'file'
  i.accept = ACCEPT
  i.multiple = true
  i.onchange = () => void openFiles([...(i.files ?? [])])
  i.click()
}
export const toggleFullscreen = () =>
  void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})

async function screenshot() {
  const blob = await viewport()?.screenshot()
  if (blob) download(`${useStore.getState().projectName ?? 'Grillz'}.png`, new Uint8Array(await blob.arrayBuffer()))
}

export function TopBar() {
  const past = useStore((s) => s.history.past), future = useStore((s) => s.history.future)
  const name = useStore((s) => s.projectName), busy = useStore((s) => !!s.job), empty = useStore((s) => !s.objects.length)
  const dirty = useStore((s) => isDirty(s)), right = useStore((s) => s.panels.right)
  return (
    <header className="topbar">
      <div className="brand">Grand Couer <span>CAD</span></div>
      <div className="group">
        <button onClick={() => confirmDiscard() && newProject()} title="New project"><FilePlus2 size={17} /><span className="wide">New</span></button>
        <button onClick={() => set({ dialog: { kind: 'open' } })} disabled={busy} title="Open project (Ctrl+O)"><FolderOpen size={17} /><span className="wide">Open</span></button>
        <button onClick={() => void saveProject()} disabled={busy || empty} title="Save project (Ctrl+S)"><Save size={17} /><span className="wide">Save</span></button>
      </div>
      <div className="group">
        <button onClick={chooseFile} disabled={busy} title="Import STL, OBJ, PLY, GLB or GLTF (Ctrl+I)"><Upload size={17} />Import</button>
        <button onClick={() => set({ dialog: { kind: 'export' } })} disabled={busy || empty} title="Export for manufacturing (Ctrl+E)"><Download size={17} />Export</button>
      </div>
      <div className="group">
        <button className="icon" onClick={undo} disabled={!past.length || busy} aria-label="Undo" title={past.length ? `Undo ${past.at(-1)!.label} (Ctrl+Z)` : 'Nothing to undo'}><Undo2 size={18} /></button>
        <button className="icon" onClick={redo} disabled={!future.length || busy} aria-label="Redo" title={future.length ? `Redo ${future[0].label} (Ctrl+Shift+Z)` : 'Nothing to redo'}><Redo2 size={18} /></button>
      </div>
      <div className="project" title={dirty ? 'Unsaved changes' : 'Saved'}>{name ?? 'Untitled'}{dirty && <i aria-label="unsaved changes" />}</div>
      <div className="group end">
        <button className="icon" onClick={() => void screenshot()} disabled={empty} aria-label="Save picture" title="Save a picture of the view"><Camera size={17} /></button>
        <ViewMenu />
        <button className="icon hide-small" onClick={() => set({ dialog: { kind: 'shortcuts' } })} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Keyboard size={17} /></button>
        <button className="icon hide-small" onClick={toggleFullscreen} aria-label="Full screen" title="Full screen (F11)"><Maximize size={17} /></button>
        <button className="icon" aria-pressed={right} onClick={() => set((s) => ({ panels: { ...s.panels, right: !right } }))} aria-label="Side panel" title="Show or hide the side panel (Tab hides all panels)"><PanelRight size={17} /></button>
      </div>
    </header>
  )
}

function ViewMenu() {
  const [open, setOpen] = useState(false)
  const view = useStore((s) => s.view), ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', close)
    addEventListener('keydown', close)
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', close) }
  }, [open])
  return (
    <div className="menu" ref={ref}>
      <button aria-expanded={open} onClick={() => setOpen(!open)} title="Camera, lighting and quality"><SlidersHorizontal size={17} /><span className="wide">View</span></button>
      {open && (
        <div className="popover">
          <Segmented label="Projection" value={view.projection} onChange={(projection) => setView({ projection })}
            options={[{ value: 'perspective', label: 'Perspective' }, { value: 'orthographic', label: 'Orthographic' }]} />
          <Toggle label="Grid (1 mm)" checked={view.grid} onChange={(grid) => setView({ grid })} />
          <Toggle label="Wireframe" checked={view.wireframe} onChange={(wireframe) => setView({ wireframe })} />
          <h4>Lighting</h4>
          <Slider label="Key light" min={0} max={5} value={view.keyLight} onChange={(keyLight) => setView({ keyLight })} />
          <Slider label="Surroundings" min={0} max={2} value={view.environment} onChange={(environment) => setView({ environment })} />
          <Slider label="Exposure" min={0.2} max={2.5} value={view.exposure} onChange={(exposure) => setView({ exposure })} />
          <Slider label="Light direction" unit="°" digits={0} min={-180} max={180} value={view.lightYaw} onChange={(lightYaw) => setView({ lightYaw })} />
          <Slider label="Light height" unit="°" digits={0} min={-90} max={90} value={view.lightPitch} onChange={(lightPitch) => setView({ lightPitch })} />
          <label className="toggle"><span>Background</span><input type="color" value={view.background} onChange={(e) => setView({ background: e.target.value })} /></label>
          <h4>Performance</h4>
          <Segmented label="Quality" value={view.quality} onChange={(quality) => setView({ quality })}
            options={[{ value: 0.5, label: 'Fast' }, { value: 0.75, label: 'Balanced' }, { value: 1, label: 'Sharp' }]} />
          <button className="wide-button" onClick={() => setView(DEFAULT_VIEW)}><Box size={15} />Reset view settings</button>
        </div>
      )}
    </div>
  )
}

import { useRef, useState } from 'react'
import { download, isBusy } from '../core/actions'
import { GEMSTONES, MATERIALS, type Finish, type GemstoneId } from '../core/materials'
import { DEFAULT_PHOTO, LOOKS, photoFinish, sizeOf, SIZES, STUDIOS, type PhotoSettings } from '../core/photo'
import { activeMesh, commit, get, isVisible, set, toast, useStore } from '../core/store'
import { viewport } from '../viewport/instance'
import { isScan, loadSurroundings, ownSurroundings } from '../viewport/photo'
import { NumberField, Row, Section, Segmented, Slider, Toggle } from './controls'

export const setPhoto = (v: Partial<PhotoSettings>) => set((s) => ({ photo: { ...s.photo, ...v } }))

async function savePicture() {
  if (isBusy()) return
  const p = get().photo, { width, height } = sizeOf(p)
  let cancelled = false
  set({ job: { label: 'Taking the picture', progress: 0, message: '', cancel: () => { cancelled = true } } })
  try {
    const b = await viewport()!.photograph(width, height, p.quality, (x) => {
      set((s) => ({ job: s.job && { ...s.job, progress: x } }))
      return !cancelled
    })
    const name = (get().projectName ?? 'Grand Couer').replace(/[\\/:*?"<>|]+/g, '_')
    download(`${name} photo.${p.type === 'jpeg' ? 'jpg' : 'png'}`, new Uint8Array(await b.arrayBuffer()))
    toast('ok', `Saved ${width} × ${height} pixels.`)
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast('error', `The picture could not be made. ${(e as Error).message}`)
  } finally { set({ job: null }) }
}

export function PhotoPanel() {
  const p = useStore((s) => s.photo), busy = useStore((s) => !!s.job), objects = useStore((s) => s.objects)
  const [own, setOwn] = useState(ownSurroundings()), file = useRef<HTMLInputElement>(null)
  const layout = objects.some((o) => isVisible(objects, o) && o.setting && !o.setting.done && o.setting.stones.length), scans = objects.some((o) => o.mesh && isScan(o))
  const load = async (f?: File) => {
    if (!f) return
    try { await loadSurroundings(f); setOwn(f.name); setPhoto({ studio: 'own' }); viewport()?.photoChanged() } catch (e) { toast('error', (e as Error).message) }
  }
  return <>
    <Section id="photo" title="Photo">
      <div className="buttons two">{Object.entries(LOOKS).map(([k, l]) => <button key={k} onClick={() => setPhoto(l.set)}>{l.label}</button>)}</div>
      <Row label="Picture"><select aria-label="Picture size" value={p.size} onChange={(e) => setPhoto({ size: e.target.value })}>{Object.entries(SIZES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}<option value="own">Own size</option></select></Row>
      {p.size === 'own' && <div className="pair"><NumberField label="Width in pixels" digits={0} min={64} max={8192} value={p.width} onCommit={(v) => setPhoto({ width: Math.round(v) })} /><span>×</span><NumberField label="Height in pixels" digits={0} min={64} max={8192} value={p.height} onCommit={(v) => setPhoto({ height: Math.round(v) })} /></div>}
      <Segmented label="File" value={p.type} onChange={(type) => setPhoto({ type })} options={[{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPG' }]} />
      <Slider label="Quality" digits={0} min={16} max={400} value={p.quality} onChange={(v) => setPhoto({ quality: Math.round(v) })} title="Number of pictures that are averaged. More is smoother and slower" />
      <div className="buttons"><button className="primary" disabled={busy || !objects.length} onClick={() => void savePicture()}>Save the picture</button><button onClick={() => viewport()?.focus(true)}>Fit in the frame</button></div>
      {layout && <p className="hint">The stones are still a layout. Build them into the metal to see them sitting in their seats.</p>}
      {scans && <Toggle label="Show the scan too" checked={p.scans} onChange={(v) => setPhoto({ scans: v })} />}
      <p className="hint">Hold the view still for a moment and the picture gets clear.</p>
    </Section>
    <LookSection />
    <Section id="photolight" title="Light">
      <Row label="Surroundings"><select aria-label="Surroundings" value={p.studio} onChange={(e) => (e.target.value === 'own' && !own ? file.current!.click() : setPhoto({ studio: e.target.value as PhotoSettings['studio'] }))}>
        {Object.entries(STUDIOS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}<option value="own">{own ?? 'Own picture…'}</option></select></Row>
      <input ref={file} type="file" accept=".hdr,.jpg,.jpeg,.png" hidden aria-label="Surroundings file" onChange={(e) => { void load(e.target.files?.[0]); e.target.value = '' }} />
      {p.studio === 'own' && <><div className="buttons"><button onClick={() => file.current!.click()}>Choose a picture</button></div>{!own && <p className="hint">The own picture is not kept in the project. Choose it again; until then the softboxes are used.</p>}</>}
      <Slider label="Turn" unit="°" digits={0} min={-180} max={180} value={p.turn} onChange={(turn) => setPhoto({ turn })} title="Moves the reflections over the metal" />
      <Slider label="Surrounding light" min={0} max={3} value={p.reflections} onChange={(reflections) => setPhoto({ reflections })} />
      <Slider label="Lamp" min={0} max={6} value={p.key} onChange={(key) => setPhoto({ key })} />
      <Slider label="Lamp left / right" unit="°" digits={0} min={-180} max={180} value={p.keyYaw} onChange={(keyYaw) => setPhoto({ keyYaw })} />
      <Slider label="Lamp height" unit="°" digits={0} min={5} max={90} value={p.keyPitch} onChange={(keyPitch) => setPhoto({ keyPitch })} />
      <Slider label="Lamp softness" unit="°" digits={0} min={0} max={40} value={p.soft} onChange={(soft) => setPhoto({ soft })} title="Size of the lamp. Larger gives softer shadows" />
      <Slider label="Exposure" min={0.2} max={3} value={p.exposure} onChange={(exposure) => setPhoto({ exposure })} />
      <div className="buttons"><button onClick={() => { const { size, width, height, type, scans: s, quality } = p; setPhoto({ ...DEFAULT_PHOTO, size, width, height, type, scans: s, quality }) }}>Reset the light</button></div>
    </Section>
    <Section id="photoback" title="Background">
      <Segmented label="Background" value={p.backdrop} onChange={(backdrop) => setPhoto({ backdrop })} options={[{ value: 'plain', label: 'Plain' }, { value: 'fade', label: 'Fading' }, { value: 'none', label: 'Transparent' }]} />
      {p.backdrop === 'none' ? <p className="hint">{p.type === 'jpeg' ? 'JPG has no transparency and gets white instead. Choose PNG.' : 'The saved PNG is transparent. The view shows the colour below it.'}</p> : null}
      <Row label="Color"><input type="color" aria-label="Background color" value={p.color} onChange={(e) => setPhoto({ color: e.target.value })} /></Row>
      <Segmented label="Ground" value={p.ground} onChange={(ground) => setPhoto({ ground })} options={[{ value: 'none', label: 'None' }, { value: 'shadow', label: 'Shadow' }, { value: 'mirror', label: 'Mirror' }]} />
      {p.ground !== 'none' && <Slider label="Shadow" min={0} max={1} value={p.shadow} onChange={(shadow) => setPhoto({ shadow })} />}
    </Section>
  </>
}

const METALS = ['silver', 'yellow', 'white', 'rose', 'platinum'] as const
function LookSection() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), gemstone = useStore((s) => s.gemstone)
  const o = activeMesh({ objects, selection })
  if (!o) return <Section id="photolook" title="Metal and stones"><p className="hint">Click a piece to change its metal.</p></Section>
  // one undo step for a whole pull at a slider
  const change = (v: { material?: typeof o.material; finish: Finish | null }) => {
    commit(`Change the finish of '${o.name}'`, (list) => list.map((x) => (x.id === o.id ? { ...x, ...v } : x)), undefined, !v.material)
  }
  const f = photoFinish(o), tune = (v: Partial<Finish>) => change({ finish: { ...f, ...v } })
  return (
    <Section id="photolook" title="Metal and stones">
      <Row label={o.name}><select aria-label="Metal of the piece" value={o.material} onChange={(e) => change({ material: e.target.value as typeof o.material, finish: null })}>
        {[...METALS, ...(METALS.includes(o.material as 'silver') ? [] : [o.material])].map((k) => <option key={k} value={k}>{MATERIALS[k].label}</option>)}</select></Row>
      <div className="buttons">{([['High polish', 0.05], ['Satin', 0.28], ['Matte', 0.5]] as const).map(([l, roughness]) => <button key={l} onClick={() => tune({ roughness })}>{l}</button>)}</div>
      <Row label="Color"><input type="color" aria-label="Metal color" value={f.color} onChange={(e) => tune({ color: e.target.value })} /></Row>
      <Slider label="Roughness" min={0} max={1} value={f.roughness} onChange={(roughness) => tune({ roughness })} />
      <Slider label="Metallic" min={0} max={1} value={f.metalness} onChange={(metalness) => tune({ metalness })} />
      <Slider label="Reflections" min={0} max={3} value={f.reflect} onChange={(reflect) => tune({ reflect })} />
      {o.finish && <div className="buttons"><button onClick={() => change({ finish: null })}>Back to {MATERIALS[o.material].label.toLowerCase()}</button></div>}
      <Row label="Stones"><select aria-label="Stones" value={gemstone} onChange={(e) => set({ gemstone: e.target.value as GemstoneId })}>{Object.entries(GEMSTONES).map(([k, g]) => <option key={k} value={k}>{g.label}</option>)}</select></Row>
    </Section>
  )
}

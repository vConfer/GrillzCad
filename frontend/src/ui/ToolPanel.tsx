import { useEffect, useMemo } from 'react'
import { applyBoolean, applySlice, editMask, meshTool, previewBoolean, rotateBy, worldBox } from '../core/actions'
import { measure } from '../core/topology'
import { activeMesh, selectedMeshes, set, setBrush, toast, useStore, type BooleanKind } from '../core/store'
import { BRUSH_INFO, stampHeight, type BrushSettings } from '../sculpt/brushes'
import type { FalloffCurve } from '../sculpt/falloff'
import { sampleStamp, type StampAlpha, type StampKind } from '../sculpt/stamps'
import { FitPanel, SectionPanel } from './FitPanels'
import { DesignPanel } from './DesignPanel'
import { ProngsPanel, StonesPanel, TextPanel } from './JewelryPanels'
import { CastingPanel } from './CastingPanel'
import { PhotoPanel } from './PhotoPanel'
import { CurvePanel, CutPanel, GrillPanel, TeethPanel } from './DentalPanels'
import { mm, Row, Section, Segmented, Slider, Toggle } from './controls'

export function ToolPanel() {
  const mode = useStore((s) => s.mode)
  if (mode === 'sculpt') return <BrushPanel />
  if (mode === 'boolean') return <BooleanPanel />
  if (mode === 'slice') return <SlicePanel />
  if (mode === 'measure') return <MeasurePanel />
  if (mode === 'teeth') return <TeethPanel />
  if (mode === 'grill') return <GrillPanel />
  if (mode === 'curve') return <CurvePanel />
  if (mode === 'cut') return <CutPanel />
  if (mode === 'fit') return <FitPanel />
  if (mode === 'section') return <SectionPanel />
  if (mode === 'cast') return <CastingPanel />
  if (mode === 'photo') return <PhotoPanel />
  if (mode === 'design') return <DesignPanel />
  if (mode === 'stones') return <StonesPanel />
  if (mode === 'prongs') return <ProngsPanel />
  if (mode === 'text') return <TextPanel />
  if (mode === 'select') return null
  return <GizmoPanel />
}

function GizmoPanel() {
  const space = useStore((s) => s.gizmoSpace), snap = useStore((s) => s.snap), mode = useStore((s) => s.mode)
  const none = useStore((s) => !selectedMeshes(s).length)
  return (
    <Section id="gizmo" title={{ translate: 'Move', rotate: 'Rotate', scale: 'Scale' }[mode as 'translate']}>
      {none && <p className="hint">Click an object to select it.</p>}
      {mode !== 'scale' && <Segmented label="Axes" value={space} onChange={(gizmoSpace) => set({ gizmoSpace })}
        options={[{ value: 'world', label: 'World axes' }, { value: 'local', label: 'Object axes' }]} />}
      <Toggle label={{ translate: 'Snap to 0.1 mm', rotate: 'Snap to 5°', scale: 'Snap to 5 %' }[mode as 'translate']} checked={snap} onChange={(v) => set({ snap: v })} />
      {mode === 'rotate' && <div className="buttons three">{(['X', 'Y', 'Z'] as const).map((a, i) =>
        <button key={a} disabled={none} onClick={() => rotateBy(i as 0, 90)}>90° {a}</button>)}</div>}
      {mode === 'scale' && <p className="hint">Scaling changes the real size in millimetres. Exact sizes can be typed under Object.</p>}
    </Section>
  )
}

const CURVES: { value: FalloffCurve; label: string }[] = [
  { value: 'smooth', label: 'Smooth' }, { value: 'dome', label: 'Dome' }, { value: 'linear', label: 'Linear' },
  { value: 'sharp', label: 'Sharp' }, { value: 'flat', label: 'Flat' }]

function BrushPanel() {
  const brush = useStore((s) => s.brush), b = useStore((s) => s.brushes[s.brush]), symmetry = useStore((s) => s.symmetry)
  const active = useStore((s) => activeMesh(s)), info = BRUSH_INFO[brush]
  useStore((s) => s.revision)
  const spacing = active ? Math.sqrt((active.mesh.geometry.boundingBox ? areaOf(active.mesh) : 0) / active.mesh.triangleCount * 2.31) : 0
  return (
    <Section id="brush" title={`${info.label} brush`}>
      {!active && <p className="hint">Click an object to sculpt it.</p>}
      <p className="hint">{info.hint}.</p>
      <Slider label="Radius" unit="mm" log min={0.1} max={20} value={b.radius} onChange={(radius) => setBrush({ radius })} title="[ and ] change the radius" />
      <Slider label="Intensity" unit="%" digits={0} min={0} max={100} value={b.intensity * 100} onChange={(v) => setBrush({ intensity: v / 100 })} />
      {brush === 'stamp' ? <StampOptions b={b} /> : <>
        <Row label="Falloff"><select value={b.falloff} aria-label="Falloff" onChange={(e) => setBrush({ falloff: e.target.value as FalloffCurve })}>
          {CURVES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select></Row>
        <Slider label="Hardness" unit="%" digits={0} min={0} max={95} value={b.hardness * 100} onChange={(v) => setBrush({ hardness: v / 100 })} />
      </>}
      {info.usesDirection && <Row label="Direction"><select value={b.direction} aria-label="Direction" onChange={(e) => setBrush({ direction: e.target.value as BrushSettings['direction'] })}>
        <option value="surface">Surface normal</option><option value="vertex">Each point’s normal</option><option value="view">Towards the camera</option></select></Row>}
      <Toggle label={`Invert: ${info.invertLabel.toLowerCase()}`} checked={b.invert} onChange={(invert) => setBrush({ invert })} title="Hold Ctrl to invert for one stroke" />
      <Toggle label="Protect the back side" checked={b.frontOnly} onChange={(frontOnly) => setBrush({ frontOnly })}
        title="Leaves surfaces that face away from the brush alone, such as the inside of a thin grill" />
      <Row label="Symmetry"><div className="axes">{(['X', 'Y', 'Z'] as const).map((a, i) => (
        <button key={a} className={`axis axis-${a}`} aria-pressed={symmetry[i]} aria-label={`Symmetry ${a}`}
          onClick={() => set({ symmetry: symmetry.map((v, k) => (k === i ? !v : v)) as [boolean, boolean, boolean] })}>{a}</button>))}</div></Row>
      <Row label="Pen pressure"><div className="axes">
        <button aria-pressed={b.pressureIntensity} onClick={() => setBrush({ pressureIntensity: !b.pressureIntensity })}>Intensity</button>
        <button aria-pressed={b.pressureRadius} onClick={() => setBrush({ pressureRadius: !b.pressureRadius })}>Radius</button></div></Row>
      {active && spacing > b.radius / 4 && (
        <div className="notice">
          The mesh has a point every {mm(spacing)} mm here on average, which is coarse for a {mm(b.radius)} mm brush.
          <button onClick={() => void meshTool('voxel_remesh', 'Voxel remesh', { voxel_mm: Math.max(0.1, Number((b.radius / 7).toFixed(2))) })}>Remesh at {mm(Math.max(0.1, b.radius / 7))} mm</button>
        </div>)}
      {brush === 'mask' && <div className="buttons"><button disabled={!active} onClick={() => editMask('clear')}>Clear mask</button>
        <button disabled={!active} onClick={() => editMask('invert')}>Invert mask</button></div>}
    </Section>
  )
}
const areas = new WeakMap<object, { version: number; area: number; volume: number; open: boolean }>()
export function statsOf(m: { positions: Float32Array; index: Uint32Array; border: Uint8Array; version: number }) {
  let a = areas.get(m)
  if (!a || a.version !== m.version) areas.set(m, (a = { version: m.version, open: m.border.includes(1), ...measure(m.positions, m.index) }))
  return a
}
const areaOf = (m: Parameters<typeof statsOf>[0]) => statsOf(m).area

const STAMPS: StampKind[] = ['round', 'ring', 'square', 'diamond', 'star', 'heart', 'cross']
const stampIcons = new Map<StampKind, string>()
function stampIcon(kind: StampKind) {
  if (!stampIcons.has(kind)) stampIcons.set(kind, drawStamp({ kind }))
  return stampIcons.get(kind)!
}
function drawStamp(s: StampAlpha) {
  const c = document.createElement('canvas'), n = 44
  c.width = c.height = n
  const x = c.getContext('2d')!, im = x.createImageData(n, n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = sampleStamp(s, ((i + 0.5) / n) * 2 - 1, 1 - ((j + 0.5) / n) * 2)
    im.data.set([231, 229, 224, v * 255], (j * n + i) * 4)
  }
  x.putImageData(im, 0, 0)
  return c.toDataURL()
}

function StampOptions({ b }: { b: BrushSettings }) {
  const custom = b.stamp.kind === 'image' ? b.stamp : null
  const preview = useMemo(() => (custom ? drawStamp(custom) : null), [custom])
  const load = () => {
    const i = document.createElement('input')
    i.type = 'file'
    i.accept = 'image/*'
    i.onchange = async () => {
      const f = i.files?.[0]
      if (!f) return
      try {
        const bmp = await createImageBitmap(f), k = Math.min(1, 512 / Math.max(bmp.width, bmp.height))
        const c = document.createElement('canvas')
        c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k))
        const x = c.getContext('2d', { willReadFrequently: true })!
        x.drawImage(bmp, 0, 0, c.width, c.height)
        const px = x.getImageData(0, 0, c.width, c.height).data, data = new Float32Array(c.width * c.height)
        // pictures with transparency use their shape; others use brightness
        let transparent = false
        for (let k = 3; k < px.length; k += 4) if (px[k] < 250) { transparent = true; break }
        for (let k = 0; k < data.length; k++) data[k] = transparent ? px[k * 4 + 3] / 255 : (0.3 * px[k * 4] + 0.59 * px[k * 4 + 1] + 0.11 * px[k * 4 + 2]) / 255
        setBrush({ stamp: { kind: 'image', image: { name: f.name, width: c.width, height: c.height, data } } })
      } catch { toast('error', `'${f.name}' could not be read as a picture.`) }
    }
    i.click()
  }
  return <>
    <div className="stamps">
      {STAMPS.map((k) => <button key={k} aria-pressed={b.stamp.kind === k} aria-label={`${k} stamp`} title={k} onClick={() => setBrush({ stamp: { kind: k } })}><img src={stampIcon(k)} alt="" /></button>)}
      <button aria-pressed={!!custom} onClick={load} title={custom?.image?.name ?? 'Load a picture: transparent or black areas stay flat, white is highest'}>
        {preview ? <img src={preview} alt="" /> : 'PNG'}</button>
    </div>
    <Slider label="Rotation" unit="°" digits={0} min={-180} max={180} value={b.stampRotation} onChange={(stampRotation) => setBrush({ stampRotation })} />
    <Row label="Height"><span className="value">{mm(stampHeight(b))} mm</span></Row>
  </>
}

const KINDS: { value: BooleanKind; label: string; help: string }[] = [
  { value: 'union', label: 'Union', help: 'Joins the objects into one solid.' },
  { value: 'subtract', label: 'Subtract', help: 'Cuts every tool out of the base.' },
  { value: 'intersect', label: 'Intersect', help: 'Keeps only the volume they share.' },
  { value: 'split', label: 'Split', help: 'Cuts the base in two along the tool and keeps both parts.' }]

function BooleanPanel() {
  const b = useStore((s) => s.boolean), selection = useStore((s) => s.selection), objects = useStore((s) => s.objects)
  const preview = useStore((s) => s.preview), busy = useStore((s) => !!s.job)
  const sel = selectedMeshes({ objects, selection }), ready = sel.length >= 2
  const patch = (v: Partial<typeof b>) => set({ boolean: { ...b, ...v }, preview: null })
  const placed = sel.map((o) => o.id + o.matrix.join()).join('|')
  // live preview: recompute shortly after the objects stop moving
  useEffect(() => {
    if (!b.live || !ready || busy || preview) return
    const total = sel.reduce((a, o) => a + o.mesh.triangleCount, 0)
    if (total > 600_000) return
    const t = setTimeout(() => { if (!useStore.getState().preview && !useStore.getState().job) void previewBoolean() }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed, b.kind, b.live, ready])
  const after = preview?.meshes.reduce((a, m) => a + statsOf(m).volume, 0)
  return (
    <Section id="boolean" title="Boolean">
      <Segmented label="Operation" value={b.kind} onChange={(kind) => patch({ kind })} options={KINDS} />
      <p className="hint">{KINDS.find((k) => k.value === b.kind)!.help}</p>
      {ready ? <ol className="operands">{sel.map((o, i) => <li key={o.id}><span className="badge">{i ? 'tool' : 'base'}</span>{o.name}</li>)}</ol>
        : <p className="hint">Click the base object first, then one or more tools, in the view or the scene list.</p>}
      {sel.length > 1 && <div className="buttons"><button onClick={() => set({ selection: [sel[1].id, sel[0].id, ...sel.slice(2).map((o) => o.id)], preview: null })}>Swap base and tool</button></div>}
      <Toggle label="Preview automatically" checked={b.live} onChange={(live) => patch({ live })} title="Turned off by itself above 600,000 triangles" />
      <Toggle label="Keep the originals, hidden" checked={b.keep} onChange={(keep) => set({ boolean: { ...b, keep } })} />
      {preview && after !== undefined && <Row label="Volume"><span className="value">{preview.volumeBefore !== null && `${mm(preview.volumeBefore, 1)} → `}{mm(after, 1)} mm³</span></Row>}
      <div className="buttons">
        {preview ? <button onClick={() => set({ preview: null, boolean: { ...b, live: false } })}>Close preview</button>
          : <button disabled={!ready || busy} onClick={() => void previewBoolean()}>Preview</button>}
        <button className="primary" disabled={!ready || busy} onClick={() => void applyBoolean()}>Apply</button>
      </div>
    </Section>
  )
}

function SlicePanel() {
  const s = useStore((x) => x.slice), objects = useStore((x) => x.objects), selection = useStore((x) => x.selection), busy = useStore((x) => !!x.job)
  const sel = selectedMeshes({ objects, selection })
  const box = sel.length === 1 ? worldBox(sel) : null
  const lo = box ? box.min.getComponent(s.axis) : -30, hi = box ? box.max.getComponent(s.axis) : 30
  useEffect(() => { // start in the middle of the object
    if (box && (s.offset <= lo || s.offset >= hi)) set({ slice: { ...s, offset: Number(((lo + hi) / 2).toFixed(2)) } })
  }, [lo, hi, s.axis])
  const patch = (v: Partial<typeof s>) => set({ slice: { ...s, ...v } })
  return (
    <Section id="slice" title="Slice">
      {!box && <p className="hint">Select one closed object to cut with a flat plane.</p>}
      <Segmented label="Plane" value={s.axis} onChange={(axis) => patch({ axis })} options={[{ value: 0, label: 'X' }, { value: 1, label: 'Y' }, { value: 2, label: 'Z' }]} />
      <Slider label="Position" unit="mm" min={lo} max={hi} value={s.offset} onChange={(offset) => patch({ offset })} />
      <Segmented label="Keep" value={s.keep} onChange={(keep) => patch({ keep })}
        options={[{ value: 'both', label: 'Keep both' }, { value: 'above', label: '+ side' }, { value: 'below', label: '− side' }]} />
      <div className="buttons"><button className="primary" disabled={!box || busy} onClick={() => void applySlice()}>Slice</button></div>
      <p className="hint">The cut is closed with a flat cap. The original is kept, hidden.</p>
    </Section>
  )
}

function MeasurePanel() {
  const list = useStore((s) => s.measurements), snap = useStore((s) => s.measureSnap), along = useStore((s) => s.measureSurface)
  return (
    <Section id="measure" title="Digital caliper">
      <p className="hint">Click two points on a surface. The distance is in millimetres.</p>
      <Segmented label="Way" value={along ? 1 : 0} onChange={(v) => set({ measureSurface: !!v })} options={[{ value: 0, label: 'Straight' }, { value: 1, label: 'Along the surface' }]} />
      <Toggle label="Snap to mesh points" checked={snap} onChange={(measureSnap) => set({ measureSnap })} />
      {list.length > 0 && <table className="measures"><thead><tr><th>Distance</th><th>ΔX</th><th>ΔY</th><th>ΔZ</th><th /></tr></thead><tbody>
        {list.map((m) => {
          const d = m.b.map((x, i) => Math.abs(x - m.a[i]))
          return <tr key={m.id}><td><b title={m.length === undefined ? undefined : `Along the surface. Straight: ${mm(Math.hypot(...d), 3)} mm`}>{m.length !== undefined && '⌒ '}{mm(m.length ?? Math.hypot(...d), 3)}</b></td>{d.map((x, i) => <td key={i}>{mm(x)}</td>)}
            <td><button className="icon mini" aria-label="Remove measurement" onClick={() => set({ measurements: list.filter((x) => x.id !== m.id) })}>×</button></td></tr>
        })}</tbody></table>}
      {list.length > 0 && <div className="buttons"><button onClick={() => set({ measurements: [] })}>Remove all</button></div>}
    </Section>
  )
}

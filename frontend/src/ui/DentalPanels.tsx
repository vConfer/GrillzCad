/** Settings for the dental tools: teeth, grill, surface curve and drawn cut. */
import { backToShell, editGuide, findShellTeeth, guideOf } from '../core/ownShell'
import { scanOf } from '../core/jewelry'
import { useMemo, useState } from 'react'
import {
  applyDrawnCut, applyStrip, applyTrim, borderToCurve, createGrill, curveLength, curvePoints, curveToTooth, editCurve, eraseTeeth, findDirection,
  findTeeth, mergeTeeth, pick, pickedTeeth, pickFront, renumber, setArch, setCurveTool, setCut, setFitLock, setShell, setTeeth, setToothNumber,
  smoothBorders, smoothCurve, teethOf,
} from '../core/dental'
import { DEFAULT_SHELL, labelColor, nameOf, parseTooth, toothName, type ShellReport } from '../core/regions'
import { activeMesh, set, toast, useStore } from '../core/store'
import { growShell } from '../core/jewelry'
import { autoOrient, type MeshObject } from '../core/actions'
import { mm, NumberField, Row, Section, Segmented, Slider, Toggle } from './controls'

const useActive = () => {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection)
  return activeMesh({ objects, selection })
}

function ToothChips() {
  const o = useActive(), t = useStore((s) => s.teeth), r = teethOf(o)
  if (!o || !r) return null
  const picked = pickedTeeth(o, t)
  // in the order in which they stand: patient's right to left
  const place = (fdi: number) => { const q = Math.floor(fdi / 10), p = fdi % 10; return !fdi ? 99 : q === 1 || q === 4 ? -p : p }
  const list = [...r.teeth].sort((a, b) => place(a.fdi) - place(b.fdi))
  return (
    <div className="teeth" role="group" aria-label="Teeth">{list.map((x) => (
      <button key={x.label} aria-pressed={picked.includes(x.label)} aria-label={`Tooth ${nameOf(x, t.numbering)}`}
        style={{ '--tooth': `rgb(${labelColor(x.label).map((c) => Math.round(c * 255)).join(' ')})` } as React.CSSProperties}
        onClick={() => pick(o, picked.includes(x.label) ? picked.filter((l) => l !== x.label) : [...picked, x.label])}>{nameOf(x, t.numbering)}</button>))}
    </div>
  )
}

function PickButtons() {
  const o = useActive(), r = teethOf(o)
  if (!o || !r) return null
  return <div className="buttons three"><button onClick={() => pickFront(3)}>Front six</button>
    <button onClick={() => pick(o, r.teeth.map((x) => x.label))}>All</button><button onClick={() => pick(o, [])}>None</button></div>
}

export function TeethPanel() {
  const o = useActive(), t = useStore((s) => s.teeth), busy = useStore((s) => !!s.job), r = teethOf(o), picked = pickedTeeth(o, t)
  const one = picked.length === 1 ? r!.teeth.find((x) => x.label === picked[0]) : null
  const isGrill = o?.regions?.kind === 'shell'
  if (o && isGrill && (guideOf(o) || !scanOf(o))) return <OwnShell o={o} busy={busy} />
  const guide = r?.guide
  return (
    <>
      {guide ? <Section id="guide" title="Teeth of your shell"><p className="hint">This is the outside of your shell, with a colour for each tooth. Split or paint below what is not right.</p>
        <div className="buttons"><button className="primary" onClick={() => backToShell(o!)}>Done, back to the shell</button></div></Section> : <Section id="teeth-find" title="Automatic detection">
        {!o ? <p className="hint">Click the scan first.</p> : isGrill ? <p className="hint">This is a grill. Click the scan with the teeth.</p> : null}
        <Segmented label="Arch" value={r?.arch ?? t.arch} onChange={setArch} options={[{ value: 'upper', label: 'Upper teeth' }, { value: 'lower', label: 'Lower teeth' }]} />
        <Slider label="Sensitivity" unit="%" digits={0} min={0} max={100} value={t.sensitivity * 100} onChange={(v) => setTeeth({ sensitivity: v / 100 })}
          title="Higher values accept fainter borders and find more teeth" />
        <Toggle label="Remove scan noise between teeth" checked={t.clean} onChange={(clean) => setTeeth({ clean })}
          title="Cuts off thin loose sheets that a scanner leaves in gaps, and closes the spot" />
        <div className="buttons"><button className="primary" disabled={busy || !o || isGrill} onClick={() => void findTeeth()}>{r ? 'Find again' : 'Find teeth'}</button>
          {o && !r && !isGrill && <button disabled={busy} onClick={() => void autoOrient(o.id)}>Auto orient arch</button>}</div>
        {!r && <p className="hint">The biting edge must point up and the front teeth towards +Z, the front view. You can also paint teeth by hand.</p>}
        {o && !r && !isGrill && <><p className="hint">Is this a grill you made in another program? Then no scan or gum line is needed.</p>
          <div className="buttons"><button disabled={busy} onClick={() => void findShellTeeth(o)}>This is my own shell</button></div></>}
      </Section>}
      {o && !isGrill && <Section id="teeth-edit" title={r ? `${r.teeth.length} teeth` : 'Mark by hand'}>
        {r && <><ToothChips /><PickButtons /></>}
        <Segmented label="Tooth tool" value={t.tool} onChange={(tool) => setTeeth({ tool })} options={[
          { value: 'select', label: 'Pick', title: 'Click teeth to pick them' }, { value: 'paint', label: 'Paint', title: 'Paint a tooth or gum' },
          { value: 'split', label: 'Split', title: 'Draw a line across a tooth' }]} />
        {t.tool === 'select' && r && <p className="hint">Click teeth in the view or above. Picked teeth are the ones a grill covers.</p>}
        {t.tool === 'split' && <p className="hint">Drag a line across a tooth to split it in two.</p>}
        {t.tool === 'paint' && <>
          <Segmented label="Paint" value={t.paint} onChange={(paint) => setTeeth({ paint })} options={[
            { value: 'tooth', label: 'This tooth' }, { value: 'new', label: 'New tooth' }, { value: 'gum', label: 'Gum' }]} />
          <Slider label="Radius" unit="mm" log min={0.2} max={8} value={t.radius} onChange={(radius) => setTeeth({ radius })} title="[ and ] change the radius" />
          <p className="hint">{t.paint === 'gum' ? 'Paint over what is not a tooth.' : t.paint === 'new' ? 'The first stroke starts a new tooth.'
            : 'Extends the picked tooth, or the one where the stroke starts. Hold Ctrl to paint gum.'}</p></>}
        {r && <>
          {one && <Row label="Number"><ToothNumber key={`${one.label}:${one.fdi}:${t.numbering}`} label={one.label} fdi={one.fdi} /></Row>}
          <div className="buttons"><button disabled={busy || picked.length < 2} onClick={mergeTeeth}>Merge picked</button>
            <button disabled={busy || !picked.length} onClick={eraseTeeth}>Turn into gum</button></div>
          <div className="buttons"><button disabled={busy || !picked.length} onClick={() => void borderToCurve()} title="Turns the border into a curve with points you can drag">Border as curve</button>
            <button disabled={busy} onClick={() => void smoothBorders()}>Smooth borders</button></div>
          <Row label="Numbering"><select aria-label="Numbering" value={t.numbering} onChange={(e) => setTeeth({ numbering: e.target.value as 'fdi' })}>
            <option value="fdi">FDI (11 to 48)</option><option value="universal">Universal (1 to 32)</option></select></Row>
          <div className="buttons"><button onClick={renumber} title="Counts from the midline. Missing teeth are not noticed.">Number again</button>
            {!guide && <button className="primary" disabled={!picked.length} onClick={() => set({ mode: 'grill' })}>Build a grill</button>}</div>
        </>}
      </Section>}
    </>
  )
}

/** A shell from another program: its teeth, how many there are, and correcting them. */
function OwnShell({ o, busy }: { o: MeshObject; busy: boolean }) {
  const g = guideOf(o), r = teethOf(g), numbering = useStore((s) => s.teeth.numbering), [by, setBy] = useState(0.3)
  return (
    <Section id="own-shell" title="Teeth of your shell">
      {!r ? <><p className="hint">Find the teeth on this shell, so that stones, the 2D chart and designs know them. No scan is needed.</p>
        <div className="buttons"><button className="primary" disabled={busy} onClick={() => void findShellTeeth(o)}>Find the teeth</button></div></>
        : <><p className="hint">{r.teeth.length} {r.teeth.length > 1 ? 'teeth' : 'tooth'}: {r.teeth.map((t) => nameOf(t, numbering)).join(', ')}, from left to right.</p>
          <Row label="How many are there?"><NumberField label="Number of teeth" digits={0} min={1} max={16} value={r.teeth.length} onCommit={(n) => void findShellTeeth(o, n)} /></Row>
          <div className="buttons"><button disabled={busy} onClick={() => editGuide(o)} title="Paint and split the teeth on a coloured copy">Correct by hand</button>
            <button disabled={busy} onClick={() => void findShellTeeth(o)}>Find again</button></div>
          <div className="buttons"><button className="primary" onClick={() => set({ mode: 'stones' })}>Go to Stones</button><button onClick={() => set({ mode: 'design' })}>Go to Design</button></div>
          {!o.setting?.done && !o.design && <><Row label="Thicken the outside by"><NumberField label="Thicken by" unit="mm" min={0.05} max={1.5} value={by} onCommit={setBy} /></Row>
            <div className="buttons"><button disabled={busy} onClick={() => void growShell(by)} title="For stones that need a thicker wall. The side that faces the teeth stays exactly as you made it">Thicken</button></div></>}</>}
    </Section>
  )
}

function ToothNumber({ label, fdi }: { label: number; fdi: number }) {
  const how = useStore((s) => s.teeth.numbering), [text, setText] = useState(fdi ? toothName(fdi, how) : '')
  const commit = () => {
    const n = parseTooth(text, how)
    if (n === fdi) return
    if (!n) { toast('info', how === 'fdi' ? 'FDI numbers run from 11 to 48, for example 11 or 23.' : 'Universal numbers run from 1 to 32.'); setText(fdi ? toothName(fdi, how) : ''); return }
    setToothNumber(label, n)
  }
  return <label className="number"><input aria-label="Tooth number" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)}
    onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
}

export function GrillPanel() {
  const o = useActive(), t = useStore((s) => s.teeth), s = useStore((x) => x.shell), busy = useStore((x) => !!x.job)
  const r = teethOf(o), picked = pickedTeeth(o, t), percent = (v: number) => Math.round(v * 100)
  return (
    <>
      <Section id="grill" title="New grill">
        {o?.regions?.kind === 'shell' ? <p className="hint">To build another grill, click the scan with the teeth.</p>
          : !r ? <><p className="hint">Find the teeth on the scan first.</p><div className="buttons"><button onClick={() => set({ mode: 'teeth' })}>Go to Teeth</button></div></>
            : <><p className="hint">{picked.length ? `Covers ${picked.length} ${picked.length > 1 ? 'teeth' : 'tooth'}.` : 'Pick the teeth to cover.'}</p><ToothChips /><PickButtons /></>}
        <Slider label="Wall thickness" unit="mm" min={0.3} max={3} value={s.thickness} onChange={(thickness) => setShell({ thickness })} />
        <Slider label="Clearance" unit="mm" min={0} max={0.5} value={s.clearance} onChange={(clearance) => setShell({ clearance })} title="Room between the teeth and the metal" />
        <Slider label="Above the gum line" unit="mm" min={-2} max={4} value={s.gum_margin} onChange={(gum_margin) => setShell({ gum_margin })} title="Negative values go over the gum" />
        <Toggle label="Connect the teeth" checked={s.connected} onChange={(connected) => setShell({ connected })} title="Off: every tooth gets its own cap" />
        <Slider label="Polish" unit="mm" min={0} max={0.4} value={s.polish} onChange={(polish) => setShell({ polish })}
          title="Bumps of the scan smaller than this do not show on the outside. The fitting side is not touched" />
        {s.connected && <Slider label="Thickness between teeth" unit="mm" min={0.3} max={3} value={s.connector} onChange={(connector) => setShell({ connector })} />}
        {s.connected && <Slider label="Groove between teeth" unit="mm" min={0} max={0.8} value={s.groove} onChange={(groove) => setShell({ groove })}
          title="Depth of the line that sets neighbouring teeth apart on the front; the back stays solid. At least 0.4 mm of metal stays under it" />}
        {s.connected && s.groove > 0 && <Slider label="Groove width" unit="mm" min={0.2} max={1.5} value={s.groove_width} onChange={(groove_width) => setShell({ groove_width })} />}
        <div className="buttons"><button className="primary" disabled={busy || !picked.length} onClick={() => void createGrill()}>Create grill</button></div>
      </Section>
      <Section id="grill-coverage" title="Coverage" open={false}>
        <Slider label="Front" unit="%" digits={0} min={0} max={100} value={percent(s.front)} onChange={(v) => setShell({ front: v / 100 })} title="Share of the tooth height, from the biting edge" />
        <Slider label="Back" unit="%" digits={0} min={0} max={100} value={percent(s.back)} onChange={(v) => setShell({ back: v / 100 })} />
        <Slider label="Biting edge left open" unit="mm" min={0} max={4} value={s.edge_open} onChange={(edge_open) => setShell({ edge_open })} title="0 covers the biting edge" />
        <Slider label="Distance to other teeth" unit="mm" min={0} max={2} value={s.side_margin} onChange={(side_margin) => setShell({ side_margin })} />
      </Section>
      <Section id="grill-edge" title="Edge" open={false}>
        <Segmented label="Edge shape" value={s.edge_style} onChange={(edge_style) => setShell({ edge_style })}
          options={[{ value: 'round', label: 'Round' }, { value: 'chamfer', label: 'Chamfer' }, { value: 'square', label: 'Square' }]} />
        {s.edge_style !== 'square' && <Slider label="Edge size" unit="mm" min={0.05} max={1} value={s.edge_size} onChange={(edge_size) => setShell({ edge_size })} />}
        <Toggle label="Raised rim along the edge" checked={s.border} onChange={(border) => setShell({ border })} />
        {s.border && <><Slider label="Rim width" unit="mm" min={0.2} max={2} value={s.border_width} onChange={(border_width) => setShell({ border_width })} />
          <Slider label="Rim height" unit="mm" min={0.05} max={1} value={s.border_height} onChange={(border_height) => setShell({ border_height })} /></>}
      </Section>
      <Section id="grill-path" title="Insertion" open={false}>
        <Toggle label="Find the direction automatically" checked={s.auto_direction} onChange={(auto_direction) => setShell({ auto_direction })} />
        {!s.auto_direction && <><Slider label="Tilt to the front" unit="°" digits={1} min={-40} max={40} value={s.tilt_front} onChange={(tilt_front) => setShell({ tilt_front })} />
          <Slider label="Tilt to the side" unit="°" digits={1} min={-40} max={40} value={s.tilt_side} onChange={(tilt_side) => setShell({ tilt_side })} />
          <div className="buttons"><button disabled={busy || !picked.length} onClick={() => void findDirection()}>Find best direction</button></div></>}
        <Slider label="Grip under the widest part" unit="mm" min={0} max={1} value={s.undercut} onChange={(undercut) => setShell({ undercut })}
          title="Undercuts deeper than this are filled, so the grill can come off" />
        <p className="hint">The grill comes off along this direction. Undercuts are filled inside the metal, except for the grip.</p>
      </Section>
      <Section id="grill-detail" title="Detail" open={false}>
        <Slider label="Detail" unit="mm" min={0.08} max={0.3} value={s.pitch} onChange={(pitch) => setShell({ pitch })} title="Smaller is finer and slower" />
        <div className="buttons"><button onClick={() => setShell(DEFAULT_SHELL)}>Reset all grill settings</button></div>
      </Section>
    </>
  )
}

/** Shown under Object for every grill made by the app. */
export function GrillReport() {
  const o = useActive(), edited = useStore((s) => { const m = activeMesh(s)?.mesh; return !!m && m.version > 0 })
  if (o?.regions?.kind !== 'shell') return null
  const { report: r, locked, settings } = o.regions
  return (
    <Section id="fit" title="Fit and wall">
      <Toggle label="Lock the fitting surface" checked={locked} onChange={(v) => setFitLock(o.id, v)} title="Brushes leave the inside alone (blue while sculpting)" />
      {r && settings ? <Values r={r} settings={settings} /> : <p className="hint">The inside was changed or came from another program. The fit check measures it.</p>}
      {o.setting?.done && r && <p className="hint">Measured before the stone seats were cut.</p>}
      {edited && r && <p className="hint">Measured when the grill was built. The outside was changed since.</p>}
      <div className="buttons"><button onClick={() => set({ mode: 'fit', preview: null })}>Go to Fit</button></div>
      {settings && <p className="hint">Comes off {Math.abs(settings.tilt_front) < 0.05 && Math.abs(settings.tilt_side) < 0.05 ? 'straight up' : `tilted ${mm(settings.tilt_front, 1)}° to the front and ${mm(settings.tilt_side, 1)}° to the side`}.
        These are measurements of the scan, not a promise that the metal fits.</p>}
    </Section>
  )
}
function Values({ r, settings }: { r: ShellReport; settings: { thickness: number } }) {
  const v = (x: number | undefined, d = 2) => <span className="value">{x === undefined ? 'not measured' : `${mm(x, d)} mm`}</span>
  const thin = r.wall_min !== undefined && r.wall_min < settings.thickness * 0.8
  return <>
    <Row label="Pieces"><span className={`value ${r.pieces > 1 ? 'error' : ''}`}>{r.pieces}</span></Row>
    <Row label="Wall, thinnest">{thin ? <span className="value error">{mm(r.wall_min!)} mm</span> : v(r.wall_min)}</Row>
    <Row label="Wall, typical">{v(r.wall_typical)}</Row>
    <Row label="Clearance, smallest">{v(r.clearance_min)}</Row>
    <Row label="Clearance, typical">{v(r.clearance_typical)}</Row>
    <Row label="Grip when it comes off">{v(r.grip)}</Row>
  </>
}

export function CurvePanel() {
  const c = useStore((s) => s.curve), t = useStore((s) => s.curveTool), busy = useStore((s) => !!s.job), objects = useStore((s) => s.objects)
  const teeth = useStore((s) => s.teeth)
  const o = c ? objects.find((x) => x.id === c.object) : null
  const length = useMemo(() => (c && o?.mesh && c.points.length > 1 ? curveLength(curvePoints(o.mesh, c), c.closed) : 0), [c, o])
  const ready = !busy && !!o?.mesh && c!.points.length > 1, onScan = o && o.regions?.kind !== 'shell'
  return (
    <>
      <Section id="curve" title="Surface curve">
        {!c || !o ? <p className="hint">Click along an object. The line follows its surface.</p> : <>
          <Row label={c.closed ? 'Closed curve' : 'Open curve'}><span className="value">{c.points.length} points · {mm(length)} mm</span></Row>
          <p className="hint">Drag a point to move it, click the line to add one, Shift-click a point to remove it.{!c.closed && ' Click the first point to close the curve.'}</p>
          <div className="buttons three"><button disabled={c.points.length < 3} onClick={smoothCurve}>Smooth</button>
            <button disabled={c.points.length < 3} onClick={() => editCurve(c.closed ? 'Open curve' : 'Close curve', { ...c, closed: !c.closed })}>{c.closed ? 'Open' : 'Close'}</button>
            <button onClick={() => editCurve('Clear curve', null)}>Clear</button></div></>}
      </Section>
      <Section id="curve-border" title="Border or groove">
        <Slider label="Width" unit="mm" min={0.2} max={4} value={t.width} onChange={(width) => setCurveTool({ width })} />
        <Slider label="Height or depth" unit="mm" min={0.1} max={2} value={t.height} onChange={(height) => setCurveTool({ height })} />
        <Segmented label="Profile" value={t.profile} onChange={(profile) => setCurveTool({ profile })} options={[{ value: 'flat', label: 'Flat' }, { value: 'round', label: 'Half round' }]} />
        {t.profile === 'flat' && <Slider label="Rounded corners" unit="mm" min={0} max={0.5} value={t.rounding} onChange={(rounding) => setCurveTool({ rounding })} />}
        <Segmented label="Side of the line" value={t.place} onChange={(place) => setCurveTool({ place })}
          options={[{ value: 'left', label: 'Left' }, { value: 'centre', label: 'Centre' }, { value: 'right', label: 'Right' }]} />
        <div className="buttons"><button className="primary" disabled={!ready} onClick={() => void applyStrip('border')}>Raised border</button>
          <button disabled={!ready} onClick={() => void applyStrip('groove')}>Groove</button></div>
        <div className="buttons"><button disabled={!ready} onClick={() => void applyStrip('separate')} title="Leaves the object alone and adds the border next to it">Border as its own object</button></div>
      </Section>
      <Section id="curve-area" title="Area inside the curve">
        <Slider label="Cut depth" unit="mm" min={0.2} max={10} value={t.depth} onChange={(depth) => setCurveTool({ depth })} title="How far the cut reaches into a solid. Use a little more than the wall." />
        <div className="buttons"><button disabled={!ready || !c!.closed} onClick={() => void applyTrim('outside')}>Cut it out</button>
          <button disabled={!ready || !c!.closed} onClick={() => void applyTrim('inside')}>Keep only this</button></div>
        {onScan && <div className="buttons"><button disabled={!ready || !c!.closed} onClick={() => void curveToTooth('new')}>Make it a tooth</button></div>}
        {onScan && pickedTeeth(o, teeth).length === 1 && <div className="buttons"><button disabled={!ready || !c!.closed} onClick={() => void curveToTooth('picked')}>Use it for the picked tooth</button></div>}
        {!c?.closed && <p className="hint">These need a closed curve.</p>}
      </Section>
    </>
  )
}

export function CutPanel() {
  const cut = useStore((s) => s.cut), outline = useStore((s) => s.outline), busy = useStore((s) => !!s.job), o = useActive()
  const help = { lasso: 'Drag around the area.', rectangle: 'Drag from corner to corner.', ellipse: 'Drag from corner to corner.',
    polygon: 'Click the corners. Click the first one, or press Enter, to finish.' }[cut.shape]
  return (
    <Section id="cut" title="Drawn cut">
      {!o && <p className="hint">Select one object in the scene list first.</p>}
      <Segmented label="Shape" value={cut.shape} onChange={(shape) => { set({ outline: null }); setCut({ shape }) }} options={[
        { value: 'lasso', label: 'Free' }, { value: 'polygon', label: 'Polygon' }, { value: 'rectangle', label: 'Box' }, { value: 'ellipse', label: 'Oval' }]} />
      <p className="hint">{help} Turn the view with the right mouse button. The cut goes straight through, as seen from the view you drew in.</p>
      <Segmented label="Keep" value={cut.keep} onChange={(keep) => setCut({ keep })} options={[
        { value: 'outside', label: 'Cut it out' }, { value: 'inside', label: 'Keep only it' }, { value: 'both', label: 'Keep both' }]} />
      <div className="buttons"><button className="primary" disabled={!outline || !o || busy} onClick={() => void applyDrawnCut()}>Cut</button>
        <button disabled={!outline} onClick={() => set({ outline: null })}>Clear shape</button></div>
      <p className="hint">The original is kept, hidden. On an open scan the edge follows the triangles.</p>
    </Section>
  )
}

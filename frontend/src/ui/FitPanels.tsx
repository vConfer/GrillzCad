/** Fit check and cross-section. */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { Matrix4, Vector3 } from 'three'
import { editMask, type MeshObject } from '../core/actions'
import {
  bestDirection, checkFit, currentFit, currentUndercut, findFitSurface, FIT_COLORS, fitPair, isGrill, mapUndercuts, pathHolds, relieve, setFit,
  summarize, useDirection as applyDirection, BLUE, GREEN, RED, YELLOW, type FitResult,
} from '../core/fit'
import { labelSpots, toothName } from '../core/regions'
import { outlinesOf, planeOf, sectionArea, snapToOutline, type Outline2D } from '../core/section'
import { isVisible, set, useStore, type FitTool, type SectionTool } from '../core/store'
import { viewport } from '../viewport/instance'
import { mm, Row, Section, Segmented, Slider, Toggle } from './controls'

const colorOf = (code: number) => { const [, r, g, b] = FIT_COLORS.find((c) => c[0] === code)!; return `rgb(${[r, g, b].map((x) => Math.round(x * 255)).join(' ')})` }
const percent = (x: number) => `${x > 0 && x < 0.005 ? '< 1' : Math.round(x * 100)} %`

function Legend({ items }: { items: [number, string, string?][] }) {
  return <ul className="legend">{items.map(([code, text, value]) => (
    <li key={code}><i style={{ background: colorOf(code) }} /><span>{text}</span>{value !== undefined && <b>{value}</b>}</li>))}</ul>
}

export function FitPanel() {
  const f = useStore((s) => s.fit), busy = useStore((s) => !!s.job)
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection)
  useStore((s) => s.fitResult); useStore((s) => s.undercutResult); useStore((s) => s.revision); useStore((s) => s.teeth)
  const { grill, scan } = fitPair({ ...useStore.getState(), objects, selection, fit: f }), known = isGrill(grill)
  const r = currentFit(), under = currentUndercut()
  const meshes = objects.filter((o) => o.mesh)
  const { low, high, wall, grip } = f
  const sum = useMemo(() => (r ? summarize(r, { ...f, low, high, wall, grip }) : null), [r, low, high, wall, grip])
  useEffect(() => { // a grill brings its own direction
    if (grill?.regions?.kind === 'shell' && f.of !== grill.id) { applyDirection(grill.regions.direction); setFit({ of: grill.id, lift: 0 }) }
  }, [grill?.id, grill?.regions])
  const choose = (label: string, value: string | undefined, onChange: (id: string) => void) => (
    <Row label={label}><select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">None</option>}{meshes.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Row>)
  return (
    <>
      <Section id="fit-check" title="Fit check">
        {choose('Grill', grill?.id, (id) => setFit({ grill: id, lift: 0 }))}
        {choose('Scan', scan?.id, (id) => setFit({ scan: id, lift: 0 }))}
        {!grill || !scan ? <p className="hint">Import a scan and make a grill for it (G), or import a grill made elsewhere from the same scan.</p>
          : !known ? <div className="notice">'{grill.name}' was not made here, so the app has to find the side that faces the teeth first. The grill has to be in place on the scan.
            <button disabled={busy} onClick={() => void findFitSurface()}>Find the fitting surface</button></div>
            : <div className="buttons"><button className="primary" disabled={busy} onClick={() => void checkFit()}>{r ? 'Check again' : 'Check the fit'}</button></div>}
        {grill && known && !r && useStore.getState().fitResult && <p className="hint">The design changed since the last check.</p>}
        {r && sum && <Results r={r} f={f} sum={sum} />}
        <Toggle label="Hide the scan here" checked={f.hideScan} onChange={(hideScan) => setFit({ hideScan })} title="Only in this view. Shows the inside of the grill" />
      </Section>
      <Section id="fit-path" title="Insertion direction">
        <Slider label="Tilt forward" unit="°" digits={1} min={-60} max={60} value={f.tilt_front} onChange={(tilt_front) => setFit({ tilt_front, lift: 0 })} />
        <Slider label="Tilt sideways" unit="°" digits={1} min={-60} max={60} value={f.tilt_side} onChange={(tilt_side) => setFit({ tilt_side, lift: 0 })} />
        <div className="buttons"><button disabled={busy || !scan} onClick={() => void bestDirection()} title="For the teeth under the grill">Best direction</button>
          <button disabled={busy || !scan} onClick={() => void mapUndercuts()} title="For the teeth under the grill">Map undercuts</button></div>
        {under && <><Toggle label="Show undercuts on the teeth" checked={f.show === 'undercut'} onChange={(on) => setFit({ show: on ? 'undercut' : 'clearance', lift: 0 })} />
          {f.show === 'undercut' && <Legend items={[[GREEN, 'No undercut'], [YELLOW, `Up to ${mm(grip)} mm`], [RED, 'Deeper']]} />}</>}
        <p className="hint">The arrow shows the way the grill comes off.</p>
      </Section>
      <Section id="fit-limits" title="Limits" open={false}>
        <Slider label="Clearance from" unit="mm" min={0} max={0.3} value={low} onChange={(v) => setFit({ low: v, high: Math.max(v, high) })} />
        <Slider label="Clearance to" unit="mm" min={0} max={1} value={high} onChange={(v) => setFit({ high: v, low: Math.min(v, low) })} />
        <Slider label="Thinnest wall" unit="mm" min={0.2} max={2} value={wall} onChange={(v) => setFit({ wall: v })} />
        <Slider label="Largest grip" unit="mm" min={0} max={0.5} value={grip} onChange={(v) => setFit({ grip: v })} title="How far the metal may have to give on its way off" />
      </Section>
      {known && scan && <Relief f={f} grill={grill!} checked={!!r} grips={!!sum && sum.grip > grip} tight={!!sum && sum.smallest < low} />}
    </>
  )
}

function Results({ r, f, sum }: { r: FitResult; f: FitTool; sum: ReturnType<typeof summarize> }) {
  const path = pathHolds(r), end = r.lifts[r.lifts.length - 1], [play, setPlay] = useState(false), lift = useRef(f.lift)
  lift.current = f.lift
  useEffect(() => {
    if (!play) return
    const from = lift.current >= end - 0.01 ? -1 : 1, t0 = performance.now(), start = lift.current, time = 2600
    let id = requestAnimationFrame(function step(now) {
      const x = Math.min(1, Math.max(0, now - t0) / time), to = from > 0 ? end : 0
      setFit({ lift: start + (to - start) * x })
      if (x < 1) id = requestAnimationFrame(step); else setPlay(false)
    })
    return () => cancelAnimationFrame(id)
  }, [play])
  const show = (v: FitTool['show']) => { setPlay(false); setFit({ show: v, lift: 0, paint: false }) }
  const over = sum.overlap > 0
  return <>
    <Segmented label="Map" value={f.show} onChange={show} options={[{ value: 'clearance', label: 'Clearance' }, { value: 'wall', label: 'Wall' }, { value: 'path', label: 'On and off' }]} />
    {f.show === 'clearance' && <>
      <Legend items={[[GREEN, `${mm(f.low)} to ${mm(f.high)} mm`, percent(sum.share[GREEN])], [YELLOW, 'Too tight', percent(sum.share[YELLOW])],
        [RED, 'Inside a tooth', percent(sum.share[RED])], [BLUE, 'Loose', percent(sum.share[BLUE])]]} />
      <Row label="Smallest"><span className={`value ${sum.smallest < 0 ? 'error' : ''}`}>{mm(sum.smallest)} mm</span></Row>
      <Row label="Typical"><span className="value">{mm(sum.typical)} mm</span></Row>
      {over && <p className="error">The metal overlaps the teeth by up to {mm(sum.overlap)} mm.</p>}
      {sum.share[BLUE] > 0.05 && <p className="hint">Blue is normal where an undercut or a gap between teeth was filled.</p>}
    </>}
    {f.show === 'wall' && <>
      <Legend items={[[RED, `Under ${mm(f.wall)} mm`], [YELLOW, `Up to ${mm(f.wall * 1.25)} mm`], [GREEN, `Up to ${mm(f.wall * 3)} mm`], [BLUE, 'Thicker']]} />
      <Row label="Thinnest"><span className={`value ${sum.wallMin < f.wall ? 'error' : ''}`}>{mm(sum.wallMin)} mm</span></Row>
      <Row label="Area too thin"><span className="value">{mm(sum.thinArea, 1)} mm²</span></Row>
      <p className="hint">The rounded edge is left out.</p>
    </>}
    {f.show === 'path' && (path ? <>
      <Slider label="Lifted" unit="mm" digits={1} min={0} max={end} value={f.lift} onChange={(v) => { setPlay(false); setFit({ lift: v, paint: false }) }} />
      <div className="buttons"><button onClick={() => setPlay(!play)}>{play ? 'Stop' : f.lift >= end - 0.01 ? 'Put it on' : 'Take it off'}</button></div>
      <Legend items={[[GREEN, 'Free'], [YELLOW, `Grips up to ${mm(f.grip)} mm`], [RED, 'Collides']]} />
      <Row label="Largest grip"><span className={`value ${sum.grip > f.grip ? 'error' : ''}`}>{mm(sum.grip)} mm</span></Row>
      <p className={sum.grip > f.grip ? 'error' : 'hint'}>{sum.grip <= 0.005 ? 'It comes off without touching the teeth, so nothing but friction holds it.'
        : `It has to give ${mm(sum.grip)} mm when lifted ${mm(sum.gripAt, 1)} mm, and is free from ${mm(sum.clear, 1)} mm.`}{sum.grip > f.grip ? ' That is over your limit.' : ''}</p>
    </> : <p className="hint">The direction changed. Check again to see the way on and off.</p>)}
    <p className="hint">Measured on the scan. It does not replace trying on a printed or cast piece.</p>
  </>
}

function Relief({ f, grill, checked, grips, tight }: { f: FitTool; grill: MeshObject; checked: boolean; grips: boolean; tight: boolean }) {
  const busy = useStore((s) => !!s.job)
  useStore((s) => s.revision)
  const painted = grill.mesh.mask.some((x) => x > 0.05)
  return (
    <Section id="fit-relief" title="Make room inside">
      <Slider label="Extra room" unit="mm" min={0.01} max={0.5} value={f.relief} onChange={(relief) => setFit({ relief })} />
      <Toggle label="Paint where to add it" checked={f.paint} onChange={(paint) => {
        setFit({ paint, lift: 0, ...(paint ? { hideScan: true } : {}) })
        if (paint) set({ selection: [grill.id] })
      }} title="Drag on the inside of the grill. Ctrl erases" />
      {f.paint && <Slider label="Brush radius" unit="mm" log min={0.2} max={8} value={f.radius} onChange={(radius) => setFit({ radius })} title="[ and ] change the radius" />}
      <div className="buttons"><button disabled={busy || !painted} onClick={() => void relieve('masked')}>Painted area</button>
        <button disabled={busy} onClick={() => void relieve('all')}>Whole inside</button></div>
      {painted && <div className="buttons"><button onClick={() => { set({ selection: [grill.id] }); editMask('clear') }}>Clear the paint</button></div>}
      {checked && (tight || grips) && <div className="buttons">
        {tight && <button disabled={busy} onClick={() => void relieve('tight')} title={`Moves the inside until ${mm(f.low)} mm is free`}>Fix tight spots</button>}
        {grips && <button disabled={busy} onClick={() => void relieve('path')} title={`Moves the inside until it grips no more than ${mm(f.grip)} mm`}>Fix the way off</button>}</div>}
      <p className="hint">Takes metal away from the inside and keeps at least {mm(f.wall)} mm of wall.</p>
    </Section>
  )
}

// ---- cross-section -------------------------------------------------------------------------------
export function SectionPanel() {
  const s = useStore((x) => x.section), objects = useStore((x) => x.objects), numbering = useStore((x) => x.teeth.numbering)
  useStore((x) => x.revision)
  const patch = (v: Partial<SectionTool>) => set({ section: { ...s, ...v } })
  const shown = objects.filter((o): o is MeshObject => !!o.mesh && isVisible(objects, o)), scan = shown.find((o) => o.regions?.kind === 'teeth')
  const plane = planeOf(s)
  // how far the objects reach along the direction in which the plane moves
  let lo = Infinity, hi = -Infinity
  for (const o of shown) {
    const b = o.mesh.geometry.boundingBox!.clone().applyMatrix4(new Matrix4().fromArray(o.matrix)), c = b.getCenter(new Vector3()), h = b.getSize(new Vector3()).multiplyScalar(0.5)
    const mid = c.dot(plane.normal), r = Math.abs(plane.normal.x) * h.x + Math.abs(plane.normal.y) * h.y + Math.abs(plane.normal.z) * h.z
    lo = Math.min(lo, mid - r); hi = Math.max(hi, mid + r)
  }
  const at = plane.origin.dot(plane.normal), some = shown.length > 0
  useEffect(() => { // start in the middle when the plane misses everything
    if (some && (at < lo || at > hi)) patch({ at: plane.origin.clone().addScaledVector(plane.normal, (lo + hi) / 2 - at).toArray() })
  }, [some, lo, hi, at])
  /** Change the plane and turn the view so that the cut faces the camera. */
  const look = (v: Partial<SectionTool>) => {
    const next = { ...s, ...v }, p = planeOf(next), n = p.normal.multiplyScalar(next.flip ? 1 : -1)
    set({ section: next })
    if (next.clip) viewport()?.controls.animateTo({ target: p.origin, yaw: next.kind === 'flat' ? 0 : Math.atan2(n.x, n.z), pitch: next.kind === 'flat' ? n.y * 1.2 : 0.2 })
  }
  const spots = scan ? labelSpots(scan.mesh) : [], teeth = scan?.regions?.kind === 'teeth' ? scan.regions.teeth : []
  const place = (fdi: number) => { const q = Math.floor(fdi / 10), p = fdi % 10; return !fdi ? 99 : q === 1 || q === 4 ? -p : p }
  const toTooth = (label: number) => {
    const spot = spots.find((x) => x.label === label)!, m = new Matrix4().fromArray(scan!.matrix)
    // across the arch: towards the middle of all teeth
    const c = new Vector3(...spot.center).applyMatrix4(m), all = spots.map((x) => new Vector3(...x.center).applyMatrix4(m))
    const near = all.filter((p) => p !== c && p.distanceTo(c) > 0.01).sort((a, b) => a.distanceTo(c) - b.distanceTo(c)).slice(0, 2)
    const along = near.length > 1 && near[0].clone().sub(c).dot(near[1].clone().sub(c)) < 0 ? near[0].clone().sub(near[1]) : near.length ? near[0].clone().sub(c) : new Vector3(1, 0, 0)
    const angle = (Math.atan2(-along.z, along.x) * 180) / Math.PI
    look({ kind: 'upright', at: c.toArray(), angle: Math.round(((angle % 180) + 180) % 180 * 10) / 10 })
  }
  const lines = shown.map((o) => ({ o, lines: outlinesOf(o, s) })).filter((x) => x.lines.length)
  return (
    <>
      <Section id="section" title="Cross-section">
        {!some ? <p className="hint">Import or add something to cut.</p> : <>
          <Drawing items={lines} />
          {teeth.length > 0 && <div className="teeth" role="group" aria-label="Section through tooth">{[...teeth].sort((a, b) => place(a.fdi) - place(b.fdi)).filter((t) => spots.some((x) => x.label === t.label)).map((t) => (
            <button key={t.label} className="plain" aria-label={`Section through tooth ${toothName(t.fdi, numbering)}`} onClick={() => toTooth(t.label)}>{toothName(t.fdi, numbering)}</button>))}</div>}
          <Segmented label="Plane" value={s.kind} onChange={(kind) => patch({ kind })} options={[{ value: 'upright', label: 'Upright' }, { value: 'flat', label: 'Flat' }]} />
          <Slider label="Position" unit="mm" min={lo} max={hi} value={at} onChange={(v) => patch({ at: plane.origin.clone().addScaledVector(plane.normal, v - at).toArray() })} />
          {s.kind === 'upright' && <Slider label="Angle" unit="°" digits={1} min={0} max={180} value={s.angle} onChange={(angle) => patch({ angle })} />}
          <Toggle label="Cut the view open" checked={s.clip} onChange={(clip) => patch({ clip })} />
          {s.clip && <div className="buttons"><button onClick={() => look({ flip: !s.flip })}>Show the other half</button></div>}
          <p className="hint">Click the model to cut there. In the drawing, click two points to measure; the wheel zooms.</p>
        </>}
      </Section>
    </>
  )
}

const path = (lines: Outline2D[], closed: boolean) => lines.filter((l) => l.closed === closed)
  .map((l) => `M${l.points.map((p) => `${p[0].toFixed(3)} ${(-p[1]).toFixed(3)}`).join('L')}${closed ? 'Z' : ''}`).join('')

function Drawing({ items }: { items: { o: MeshObject; lines: Outline2D[] }[] }) {
  const svg = useRef<SVGSVGElement>(null), [zoom, setZoom] = useState<{ x: number; y: number; k: number } | null>(null)
  const [points, setPoints] = useState<[number, number][]>([]), [hover, setHover] = useState<[number, number] | null>(null)
  const all = items.flatMap((i) => i.lines), key = all.reduce((a, l) => a + l.points.length + l.points[0][0], 0)
  useEffect(() => { setPoints([]); setHover(null) }, [key]) // a measurement belongs to one section
  if (!all.length) return <p className="hint">The plane does not cut anything here.</p>
  const grills = items.filter((i) => isGrill(i.o)), focus = (grills.length ? grills : items).flatMap((i) => i.lines.flatMap((l) => l.points))
  const xs = focus.map((p) => p[0]), ys = focus.map((p) => p[1])
  const min = (a: number[]) => a.reduce((m, x) => Math.min(m, x), Infinity), max = (a: number[]) => a.reduce((m, x) => Math.max(m, x), -Infinity)
  const cx = (min(xs) + max(xs)) / 2, cy = (min(ys) + max(ys)) / 2, size = Math.max(max(xs) - min(xs), max(ys) - min(ys), 1) * 1.15
  const k = zoom?.k ?? 1, w = size / k, x0 = cx + (zoom?.x ?? 0) - w / 2, y0 = -(cy + (zoom?.y ?? 0)) - w / 2
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect()
    return [x0 + ((e.clientX - r.left) / r.width) * w, -(y0 + ((e.clientY - r.top) / r.height) * w)]
  }
  const snapped = (e: { clientX: number; clientY: number }) => { const p = at(e); return snapToOutline(p[0], p[1], all, w * 0.05) }
  const wheel = (e: WheelEvent) => {
    const p = at(e), next = Math.min(40, Math.max(1, k * Math.exp(-e.deltaY * 0.0015))), t = k / next
    const c: [number, number] = [cx + (zoom?.x ?? 0), cy + (zoom?.y ?? 0)]
    setZoom(next === 1 ? null : { k: next, x: p[0] + (c[0] - p[0]) * t - cx, y: p[1] + (c[1] - p[1]) * t - cy })
  }
  const line = points.length === 2 ? points : points.length === 1 && hover ? [points[0], hover] : null
  const length = line && Math.hypot(line[0][0] - line[1][0], line[0][1] - line[1][1]), bar = [0.1, 0.2, 0.5, 1, 2, 5, 10].filter((b) => b < w / 3).at(-1) ?? 0.1
  return (
    <figure className="drawing">
      <svg ref={svg} viewBox={`${x0} ${y0} ${w} ${w}`} role="img" aria-label="Cross-section drawing" onWheel={wheel}
        onPointerMove={(e: PointerEvent) => setHover(snapped(e))} onPointerLeave={() => setHover(null)}
        onClick={(e) => { const p = snapped(e); if (p) setPoints(points.length === 1 ? [points[0], p] : [p]) }} onDoubleClick={() => setZoom(null)}>
        {items.map(({ o, lines }) => { const c = isGrill(o) ? 'grill' : o.regions?.kind === 'teeth' ? 'scan' : 'other'; return (
          <g key={o.id} className={c}><path d={path(lines, true)} fillRule="evenodd" /><path className="open" d={path(lines, false)} /></g>) })}
        {line && <line x1={line[0][0]} y1={-line[0][1]} x2={line[1][0]} y2={-line[1][1]} className="measure" />}
        {[...points, ...(hover ? [hover] : [])].map((p, i) => <circle key={i} cx={p[0]} cy={-p[1]} r={w * 0.009} />)}
        <path className="bar" d={`M${x0 + w * 0.04} ${y0 + w * 0.95}h${bar}`} />
        <text x={x0 + w * 0.04} y={y0 + w * 0.93} fontSize={w * 0.045}>{bar} mm</text>
      </svg>
      <figcaption>{length !== null ? <b>{mm(length)} mm</b> : 'Click two points to measure'}{grills.length > 0 && <span>Metal {mm(grills.reduce((a, g) => a + sectionArea(g.lines), 0), 1)} mm²</span>}</figcaption>
    </figure>
  )
}

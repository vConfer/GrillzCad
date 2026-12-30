import { Copy, Eraser, FlipHorizontal2, Maximize, Minus, MousePointer2, Paintbrush, PenLine, Plus, Save, SprayCan, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { addLine, areaAt, copyTooth, footingAt, isCurrent, lift, lineOfStones, locate, onArea, openChart, saveChart, sizesOf, type ChartArea, type Spot, type StoneChart, type V2 } from '../core/chart'
import { newId, type MeshObject } from '../core/actions'
import { gapTo, newStone, paintStones, type Setting } from '../core/gems'
import { currentCheck, editSetting, fillStones, keepBeads, metal, PATTERNS, removeStones, scanOf, setStoneTool, settingOf } from '../core/jewelry'
import { activeMesh, get, set, toast, useStore } from '../core/store'
import { viewport } from '../viewport/instance'
import { mm, NumberField, Segmented } from './controls'

type Tool = 'select' | 'place' | 'paint' | 'erase' | 'line'
type Drag =
  | { kind: 'pan'; x: number; y: number; cx: number; cy: number }
  | { kind: 'box'; from: V2; to: V2; add: boolean }
  | { kind: 'move'; from: V2; spots: Map<string, Spot>; ids: string[]; setting: Setting; moved: boolean; click: string; many: boolean }
  | { kind: 'brush'; setting: Setting; erase: boolean; last: V2 | null; changed: boolean }
  | { kind: 'line'; from: Spot; to: V2 }

/** The teeth laid flat under the 3D view. Every change here is a change of the 3D layout. */
export function StoneChartPanel() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), chart = useStore((s) => s.chart), mode = useStore((s) => s.mode)
  const busy = useStore((s) => !!s.job), t = useStore((s) => s.stoneTool), q = useStore((s) => s.prongTool)
  const active = activeMesh({ objects, selection }), o = active && active.regions?.kind !== 'teeth' && !active.setting?.done ? (active as MeshObject) : null
  const [extra, setExtra] = useState<'erase' | 'line' | null>(null), [tooth, setTooth] = useState<number | null>(null), [copy, setCopy] = useState<{ from: number; mirror: boolean } | null>(null)
  const stones = mode !== 'prongs', tool: Tool = extra ?? (stones ? t.tool : q.tool), current = isCurrent(chart, o), scan = !!scanOf(o)
  const st = settingOf(o), sizes = sizesOf(st.stones)
  useEffect(() => { if (o && !current && !busy) void openChart(o) }, [o?.id, o?.mesh, o?.mesh.shapeVersion, current, busy]) // also after the metal was sculpted
  useEffect(() => { setExtra(null) }, [mode, t.tool, q.tool])
  useEffect(() => { setTooth(null); setCopy(null) }, [o?.id])
  const pick = (v: Tool) => {
    setCopy(null)
    if (stones && v !== 'line') setStoneTool({ tool: v }); else if (!stones && (v === 'select' || v === 'place')) set({ prongTool: { ...get().prongTool, tool: v } })
    setExtra(v === 'line' || (!stones && v === 'erase') ? v : null)
  }
  const icon = (v: Tool, I: typeof X, label: string, hint: string) => <button key={v} className="icon" aria-pressed={tool === v && !copy} aria-label={label} title={hint} onClick={() => pick(v)}><I size={17} /></button>
  const area = current && chart!.areas.find((a) => a.key === tooth)
  const onTooth = area ? onArea(chart!, st.stones, area.key).length : 0
  const middle = (a: ChartArea) => { // a place that surely belongs to the tooth
    let best = 0, at: V2 = [0, 0]
    for (let i = 2; i < a.nu; i += 3) for (let j = 2; j < a.nv; j += 3) if (a.m[i * a.nv + j]) { const w = -Math.hypot(i - a.nu / 2, j - a.nv / 2) + 1e6; if (w > best) { best = w; at = [a.lo[0] + i * a.step, a.lo[1] + j * a.step] } }
    return lift(a, ...at).p.toArray()
  }
  const layout = <select aria-label="Layout for filling" value={t.pattern} title={PATTERNS.find((x) => x.value === t.pattern)!.title} onChange={(e) => setStoneTool({ pattern: e.target.value as typeof t.pattern })}>{PATTERNS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
  return (
    <section className="chart" aria-label="Stone chart">
      <header>
        <strong>Stone chart</strong>
        <div className="chart-kind"><Segmented label="Edit" value={stones ? 'stones' : 'prongs'} onChange={(m) => { setCopy(null); set({ mode: m }) }} options={[{ value: 'stones', label: 'Stones' }, { value: 'prongs', label: 'Prongs' }]} /></div>
        <div className="group" role="group" aria-label="Chart tool">
          {icon('select', MousePointer2, 'Select on the chart', 'Click, or drag a box. Drag a selected one to move it')}
          {icon('place', Plus, 'Place on the chart', 'Click where it goes')}
          {stones && icon('paint', Paintbrush, 'Paint on the chart', 'Drag to add stones')}
          {stones && icon('line', PenLine, 'Row on the chart', 'Drag a line: stones are spread evenly along it')}
          {icon('erase', Eraser, 'Erase on the chart', 'Click or drag over what should go')}
        </div>
        {stones ? <NumberField label="Size of new stones" value={t.diameter} min={0.5} max={8} unit="mm" onCommit={(diameter) => setStoneTool({ diameter })} />
          : <NumberField label="Size of new prongs" value={q.d} min={0.2} max={2} unit="mm" onCommit={(d) => set({ prongTool: { ...q, d } })} />}
        {!scan && o && t.area === 'teeth' && <button disabled={busy} onClick={() => viewport()?.pickNext((p) => void openChart(o, [p]))} title="Then click a tooth of the grill in the 3D view">Add an area</button>}
        <div className="group end">
          <button className="icon" aria-label="Save the chart" title="Save as a drawing in real size (SVG)" disabled={!current || !chart!.areas.length} onClick={() => saveChart(o!, chart!)}><Save size={17} /></button>
          <button className="icon" aria-label="Close the chart" title="Close" onClick={() => set({ chartOpen: false })}><X size={17} /></button>
        </div>
      </header>
      {current && chart!.areas.length > 0 && <Sheet o={o!} chart={chart!} tool={tool} stones={stones} tooth={tooth} onTooth={(k) => {
        if (copy && k !== null) { copyTooth(o!, chart!, copy.from, k, copy.mirror); setCopy(null) }
        setTooth(k)
      }} copying={!!copy} />}
      {!(current && chart!.areas.length > 0) && <div className="chart-empty"><p>{!active ? 'Click the grill to see its teeth laid flat.' : !o ? 'Click the grill, or go back to its layout, to edit stones here.' : busy ? 'Laying the teeth flat…'
        : 'This metal has no scan with marked teeth. Press Add an area, then click a tooth of the grill in the 3D view.'}</p></div>}
      <footer>
        {copy ? <span className="chart-note">Click the tooth that gets this layout. <button onClick={() => setCopy(null)}>Cancel</button></span> : area ? <>
          <span>Tooth {area.name}: {onTooth}</span>
          {layout}
          <button disabled={busy} onClick={() => void fillStones(middle(area))} title="Fill this tooth with the settings on the right"><SprayCan size={14} />Fill</button>
          <button disabled={!onTooth} onClick={() => setCopy({ from: area.key, mirror: false })} title="Same layout on another tooth"><Copy size={14} />Copy to…</button>
          <button disabled={!onTooth} onClick={() => setCopy({ from: area.key, mirror: true })} title="Mirror image on another tooth"><FlipHorizontal2 size={14} />Mirror to…</button>
          <button disabled={!onTooth} onClick={() => removeStones(onArea(chart!, st.stones, area.key).map((x) => x.id))}><Trash2 size={14} />Clear</button>
        </> : <>{layout}{scan && t.area === 'teeth' && current && <button disabled={busy} onClick={() => void fillStones()} title="Fill every tooth with the settings on the right"><SprayCan size={14} />Fill all teeth</button>}<span>Click a tooth to work on it alone.</span></>}
        <span className="sizes">{sizes.map((s) => <button key={s.d} title="Select all of this size" onClick={() => { set({ mode: 'stones' }); setStoneTool({ tool: 'select', selected: st.stones.filter((x) => x.d.toFixed(2) === s.d).map((x) => x.id) }) }}><i style={{ background: s.colour }} />{s.d} mm × {s.count}</button>)}
          {!sizes.length && 'No stones yet'}</span>
      </footer>
    </section>
  )
}

function Sheet({ o, chart, tool, stones, tooth, onTooth, copying }: { o: MeshObject; chart: StoneChart; tool: Tool; stones: boolean; tooth: number | null; onTooth: (k: number | null) => void; copying: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), view = useRef<{ x: number; y: number; k: number } | null>(null), drag = useRef<Drag | null>(null), over = useRef<V2 | null>(null), frame = useRef(0), own = useRef(false)
  const latest = useRef({ o, chart, tool, stones, tooth, copying })
  latest.current = { o, chart, tool, stones, tooth, copying }

  const fit = () => {
    own.current = false
    const c = ref.current!, w = c.clientWidth, h = c.clientHeight, a = latest.current.chart.areas
    const x0 = Math.min(...a.map((z) => z.at[0] + z.min[0])), x1 = Math.max(...a.map((z) => z.at[0] + z.max[0])), y0 = Math.min(...a.map((z) => z.at[1] + z.min[1])) - 1.6, y1 = Math.max(...a.map((z) => z.at[1] + z.max[1]))
    view.current = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: Math.max(2, Math.min((w - 24) / (x1 - x0), (h - 16) / (y1 - y0))) }
    redraw()
  }
  const zoom = (f: number, x = ref.current!.clientWidth / 2, y = ref.current!.clientHeight / 2) => {
    own.current = true // the size of the window no longer decides the scale
    const v = view.current!, [px, py] = sheet(x, y), k = Math.min(400, Math.max(3, v.k * f))
    view.current = { k, x: px - (x - ref.current!.clientWidth / 2) / k, y: py + (y - ref.current!.clientHeight / 2) / k }
    redraw()
  }
  const sheet = (x: number, y: number): V2 => { const v = view.current!, c = ref.current!; return [v.x + (x - c.clientWidth / 2) / v.k, v.y - (y - c.clientHeight / 2) / v.k] }
  const live = () => { const d = drag.current; return d && (d.kind === 'move' || d.kind === 'brush') ? d.setting : settingOf(latest.current.o) }
  const redraw = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(draw) }

  const draw = () => {
    const c = ref.current, v = view.current
    if (!c || !v) return
    const { o, chart, tool, stones, tooth, copying } = latest.current, s = get(), g = c.getContext('2d')!, r = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight, st = live()
    if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r) }
    const X = (x: number) => w / 2 + (x - v.x) * v.k, Y = (y: number) => h / 2 - (y - v.y) * v.k
    g.setTransform(r, 0, 0, r, 0, 0)
    g.clearRect(0, 0, w, h)
    const pointer = over.current && !drag.current ? areaAt(chart.areas, ...over.current) : null
    for (const a of chart.areas) {
      const path = new Path2D()
      for (const l of a.outline) { l.forEach(([u, q], i) => path[i ? 'lineTo' : 'moveTo'](X(a.at[0] + u), Y(a.at[1] + q))); path.closePath() }
      g.fillStyle = copying && pointer?.area === a ? '#6b5526' : '#4a3d22'
      g.fill(path, 'evenodd')
      g.strokeStyle = a.key === tooth ? '#d9b36c' : '#8a7340'
      g.lineWidth = a.key === tooth ? 2 : 1
      g.stroke(path)
      g.fillStyle = a.key === tooth ? '#d9b36c' : '#a3a6a8'
      g.font = '12px system-ui'
      g.textAlign = 'center'
      g.fillText(a.name, X(a.at[0] + (a.min[0] + a.max[0]) / 2), Y(a.at[1] + a.min[1]) + 15)
    }
    const disc = (at: Spot, d: number) => { g.beginPath(); g.arc(X(at.area.at[0] + at.u), Y(at.area.at[1] + at.v), (d / 2) * v.k, 0, 2 * Math.PI) }
    const colour = new Map(sizesOf(settingOf(o).stones).map((z) => [z.d, z.colour])), check = drag.current ? null : currentCheck(o), picked = new Set(s.stoneTool.selected), held = new Set(s.prongTool.selected)
    g.globalAlpha = stones ? 1 : 0.45
    st.stones.forEach((x, i) => {
      const at = locate(chart.areas, x)
      if (!at) return
      disc(at, x.d)
      g.fillStyle = colour.get(x.d.toFixed(2)) ?? '#f4f1ea'
      g.fill()
      const bad = check && (check.left[i] <= 0.005 || check.between[i] <= 0 ? '#ff3b30' : check.left[i] < s.seat.floor - 0.005 || check.between[i] < s.seat.metal - 0.02 ? '#ffa040' : null), on = stones && picked.has(x.id)
      g.strokeStyle = on ? '#ffc24a' : bad || '#16181b'
      g.lineWidth = on ? 3 : bad ? 2.5 : 1
      g.stroke()
    })
    g.globalAlpha = 1
    for (const x of st.prongs) {
      const at = locate(chart.areas, x)
      if (!at) continue
      disc(at, x.d)
      g.fillStyle = !stones && held.has(x.id) ? '#ff6a2b' : stones ? '#c9a24bb0' : '#e3bd66'
      g.fill()
      if (!stones) { g.strokeStyle = '#16181b'; g.lineWidth = 1; g.stroke() }
    }
    const d = drag.current
    if (d?.kind === 'box') { g.strokeStyle = '#ffc24a'; g.lineWidth = 1; g.setLineDash([4, 3]); g.strokeRect(X(d.from[0]), Y(d.from[1]), (d.to[0] - d.from[0]) * v.k, -(d.to[1] - d.from[1]) * v.k); g.setLineDash([]) }
    if (d?.kind === 'line') {
      g.strokeStyle = '#ffc24a'
      g.lineWidth = 1.5
      for (const x of lineOfStones(o.mesh, d.from.area, [d.from.u, d.from.v], [d.to[0] - d.from.area.at[0], d.to[1] - d.from.area.at[1]], s.stoneTool.diameter)) { const at = locate(chart.areas, x); if (at) { disc(at, x.d); g.stroke() } }
    }
    if (over.current && (tool === 'paint' || (tool === 'erase' && stones)) && d?.kind !== 'pan') { g.beginPath(); g.arc(X(over.current[0]), Y(over.current[1]), s.stoneTool.radius * v.k, 0, 2 * Math.PI); g.strokeStyle = tool === 'erase' ? '#e5705f' : '#fff'; g.lineWidth = 1.2; g.stroke() }
    if (pointer && tool === 'place' && !copying && !hit(over.current!)) {
      const size = stones ? s.stoneTool.diameter : s.prongTool.d, f = footingAt(o.mesh, pointer, size)
      const bad = stones && gapTo(newStone('ghost', f, size), st.stones, s.gem, s.seat) < s.seat.metal - 0.004
      disc(pointer, size)
      g.fillStyle = bad ? '#ff403080' : '#ffffff70'
      g.fill()
    }
  }
  /** Stone or prong under a place on the sheet. */
  const hit = (p: V2) => {
    const { o, chart, stones } = latest.current, st = settingOf(o), pad = 3 / view.current!.k
    let best: string | null = null, near = Infinity
    for (const x of stones ? st.stones : st.prongs) { const at = locate(chart.areas, x), d = at ? Math.hypot(at.area.at[0] + at.u - p[0], at.area.at[1] + at.v - p[1]) : Infinity; if (d < x.d / 2 + (stones ? 0 : pad) && d < near) { near = d; best = x.id } }
    return best
  }
  const select = (ids: string[]) => (latest.current.stones ? setStoneTool({ selected: ids }) : set({ prongTool: { ...get().prongTool, selected: ids } }))
  const chosen = () => (latest.current.stones ? get().stoneTool.selected : get().prongTool.selected)

  const brush = (d: Extract<Drag, { kind: 'brush' }>, p: V2) => {
    const { o, chart, stones } = latest.current, s = get(), r = s.stoneTool.radius
    if (d.last && Math.hypot(p[0] - d.last[0], p[1] - d.last[1]) < Math.min(0.25, r / 4)) return
    d.last = p
    const far = (x: { p: [number, number, number]; d: number }, reach: number) => { const at = locate(chart.areas, x); return !at || Math.hypot(at.area.at[0] + at.u - p[0], at.area.at[1] + at.v - p[1]) > Math.max(reach, x.d / 2) }
    if (d.erase && !stones) { const prongs = d.setting.prongs.filter((x) => far(x, 0.25)); if (prongs.length !== d.setting.prongs.length) { d.setting = { ...d.setting, prongs }; d.changed = true } }
    else if (d.erase) { const left = d.setting.stones.filter((x) => far(x, r)); if (left.length !== d.setting.stones.length) { d.setting = { ...d.setting, stones: left }; d.changed = true } }
    else {
      const at = areaAt(chart.areas, ...p)
      if (!at) return
      const f = footingAt(o.mesh, at, s.stoneTool.diameter), more = paintStones(o.mesh, d.setting.stones, f.p, f.n, r, s.stoneTool.diameter, s.gem, s.seat, newId).filter((x) => locate(chart.areas, x))
      if (more.length) { d.setting = { ...d.setting, stones: [...d.setting.stones, ...more] }; d.changed = true }
    }
    if (d.changed) viewport()?.showSetting(o, d.setting)
  }

  const down = (e: React.PointerEvent) => {
    const c = ref.current!, b = c.getBoundingClientRect(), p = sheet(e.clientX - b.left, e.clientY - b.top), { o, chart, tool, stones, copying } = latest.current
    c.setPointerCapture(e.pointerId)
    if (e.button === 1 || e.button === 2) { own.current = true; drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, cx: view.current!.x, cy: view.current!.y }; return }
    if (get().job) return
    const at = areaAt(chart.areas, ...p), id = hit(p), many = e.shiftKey || e.ctrlKey || e.metaKey
    if (copying) return onTooth(at?.area.key ?? null)
    if (at) onTooth(at.area.key)
    if (!metal(o)) return
    if (tool === 'erase' || tool === 'paint') { const d: Drag = { kind: 'brush', setting: settingOf(o), erase: tool === 'erase', last: null, changed: false }; drag.current = d; brush(d, p); return redraw() }
    if (tool === 'line') { if (at) drag.current = { kind: 'line', from: at, to: p }; return redraw() }
    if (id) {
      const ids = chosen().includes(id) ? chosen() : [id], st = settingOf(o), spots = new Map<string, Spot>()
      for (const x of stones ? st.stones : st.prongs) if (ids.includes(x.id)) { const z = locate(chart.areas, x); if (z) spots.set(x.id, z) }
      drag.current = { kind: 'move', from: p, spots, ids, setting: st, moved: false, click: id, many }
      return
    }
    if (tool === 'place' && at) {
      const s = get(), st = settingOf(o)
      if (stones) {
        const x = newStone(newId(), footingAt(o.mesh, at, s.stoneTool.diameter), s.stoneTool.diameter), gap = gapTo(x, st.stones, s.gem, s.seat)
        if (gap < s.seat.metal - 0.004) return toast('info', gap < 0 ? 'A stone here would overlap another one. Use a smaller size, or move its neighbours.' : `Only ${mm(gap)} mm of metal would be left between the stones; the setting asks for ${mm(s.seat.metal)} mm.`)
        editSetting(o, 'Place stone', { stones: [...st.stones, x] })
        return select([x.id])
      }
      const f = footingAt(o.mesh, at, s.prongTool.d), x = { id: newId(), p: f.p.toArray(), n: f.n.toArray(), d: s.prongTool.d, h: s.prongTool.h, auto: false }
      editSetting(o, 'Place prong', { prongs: [...st.prongs, x] })
      return select([x.id])
    }
    drag.current = { kind: 'box', from: p, to: p, add: many }
  }
  const move = (e: React.PointerEvent) => {
    const b = ref.current!.getBoundingClientRect(), p = sheet(e.clientX - b.left, e.clientY - b.top), d = drag.current, { o, chart, stones } = latest.current, k = view.current!.k
    over.current = p
    if (d?.kind === 'pan') view.current = { ...view.current!, x: d.cx - (e.clientX - d.x) / k, y: d.cy + (e.clientY - d.y) / k }
    else if (d?.kind === 'box' || d?.kind === 'line') d.to = p
    else if (d?.kind === 'brush') brush(d, p)
    else if (d?.kind === 'move') {
      const dx = p[0] - d.from[0], dy = p[1] - d.from[1]
      if (!d.moved && Math.hypot(dx, dy) * k < 4) return
      d.moved = true
      const st = settingOf(o)
      // everything keeps its place in the group; a stone that would leave its tooth goes to the tooth under it, or stays
      const land = <T extends { id: string; p: [number, number, number]; n: [number, number, number]; d: number }>(x: T): T => {
        const at = d.spots.get(x.id)
        if (!at) return x
        const to = areaAt(chart.areas, at.area.at[0] + at.u + dx, at.area.at[1] + at.v + dy)
        if (!to) return (stones ? d.setting.stones : d.setting.prongs).find((z) => z.id === x.id) as unknown as T
        const f = footingAt(o.mesh, to, x.d)
        return { ...x, p: f.p.toArray(), n: f.n.toArray() }
      }
      d.setting = stones ? { ...st, stones: st.stones.map(land) } : { ...st, prongs: st.prongs.map((x) => (d.spots.has(x.id) ? { ...land(x), auto: false } : x)) }
      viewport()?.showSetting(o, d.setting)
    }
    redraw()
  }
  const up = (cancelled = false) => {
    const d = drag.current, { o, chart, stones } = latest.current
    drag.current = null
    viewport()?.showSetting(null)
    redraw()
    if (!d || cancelled) return
    if (d.kind === 'move') {
      if (!d.moved) return select(d.many ? (chosen().includes(d.click) ? chosen().filter((x) => x !== d.click) : [...chosen(), d.click]) : [d.click])
      if (stones) editSetting(o, 'Move stones', { stones: d.setting.stones })
      else { keepBeads(); editSetting(o, 'Move prongs', { prongs: d.setting.prongs }) }
      select(d.ids)
    } else if (d.kind === 'box') {
      const [x0, x1] = [d.from[0], d.to[0]].sort((a, b) => a - b), [y0, y1] = [d.from[1], d.to[1]].sort((a, b) => a - b), st = settingOf(o)
      const ids = (stones ? st.stones : st.prongs).filter((x) => { const at = locate(chart.areas, x), u = at && at.area.at[0] + at.u, v = at && at.area.at[1] + at.v; return at && u! >= x0 && u! <= x1 && v! >= y0 && v! <= y1 }).map((x) => x.id)
      select(d.add ? [...new Set([...chosen(), ...ids])] : ids)
      if (!areaAt(chart.areas, ...d.from) && !ids.length) onTooth(null)
    } else if (d.kind === 'brush' && d.changed) {
      if (stones) { const n = d.setting.stones.length - settingOf(o).stones.length; editSetting(o, n > 0 ? `Paint ${n} stones` : `Erase ${-n} stones`, { stones: d.setting.stones }) }
      else { keepBeads(); editSetting(o, 'Erase prongs', { prongs: d.setting.prongs }) }
    } else if (d.kind === 'line') addLine(o, d.from.area, [d.from.u, d.from.v], [d.to[0] - d.from.area.at[0], d.to[1] - d.from.area.at[1]])
  }

  useEffect(() => {
    const c = ref.current!, ro = new ResizeObserver(() => (view.current && own.current ? redraw() : fit()))
    ro.observe(c)
    const wheel = (e: WheelEvent) => { e.preventDefault(); const b = c.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top) }
    c.addEventListener('wheel', wheel, { passive: false })
    const stop = useStore.subscribe((s) => [s.objects, s.check, s.stoneTool, s.prongTool, s.seat] as const, redraw, { equalityFn: (a, b) => a.every((x, i) => x === b[i]) })
    return () => { ro.disconnect(); stop(); c.removeEventListener('wheel', wheel); cancelAnimationFrame(frame.current); viewport()?.showSetting(null) }
  }, [])
  useEffect(() => { if (view.current) fit() }, [chart])
  useEffect(redraw)
  return <div className="sheet">
    <canvas ref={ref} aria-label="Teeth laid flat" className={copying || tool !== 'select' ? 'cross' : ''} onPointerDown={down} onPointerMove={move} onPointerUp={() => up()} onPointerCancel={() => up(true)} onPointerLeave={() => { over.current = null; redraw() }} onContextMenu={(e) => e.preventDefault()} />
    <div className="sheet-zoom"><button className="icon" aria-label="Zoom in on the chart" onClick={() => zoom(1.3)}><Plus size={15} /></button><button className="icon" aria-label="Zoom out of the chart" onClick={() => zoom(1 / 1.3)}><Minus size={15} /></button><button className="icon" aria-label="Show the whole chart" onClick={fit}><Maximize size={15} /></button></div>
  </div>
}

import { useEffect, useMemo, useState } from 'react'
import {
  addAlloy, alloyOf, bestPrintDirection, buildDirection, castingSheet, castingStale, checkCasting, currentCasting, errorPercent, grams, GRAMS_PER_DWT, GRAMS_PER_OZT, makePattern, removeAlloy,
  setCasting, setDensity, solidOf, stoneWeight, weightOf, type Spot,
} from '../core/casting'
import { download, type MeshObject } from '../core/actions'
import { GEMSTONES } from '../core/materials'
import { activeMesh, selectedMeshes, set, useStore } from '../core/store'
import { viewport } from '../viewport/instance'
import { mm, NumberField, Row, Section, Segmented, Slider } from './controls'

const CODES: Record<number, { one: string; many: string; color: string }> = {
  1: { one: 'thin wall', many: 'thin walls', color: '#eb3a30' }, 2: { one: 'thin detail', many: 'thin details', color: '#f58c1f' }, 3: { one: 'narrow gap', many: 'narrow gaps', color: '#8a5cf2' },
}

export function CastingPanel() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), busy = useStore((s) => !!s.job)
  useStore((s) => s.revision)
  const o = activeMesh({ objects, selection }), sel = selectedMeshes({ objects, selection })
  if (!o) return <Section id="cast" title="Casting"><p className="hint">Click the grill to weigh and check it.</p></Section>
  const solid = !solidOf(o.mesh).open
  return <>
    <WeightSection sel={sel} o={o} />
    {solid && <CheckSection o={o} busy={busy} />}
    {solid && <PatternSection o={o} busy={busy} />}
    {solid && <SheetSection o={o} />}
  </>
}

function WeightSection({ sel, o }: { sel: MeshObject[]; o: MeshObject }) {
  const t = useStore((s) => s.casting), gemstone = useStore((s) => s.gemstone)
  const [adding, setAdding] = useState(false), [name, setName] = useState(''), [density, setNew] = useState(13)
  const a = alloyOf(t), w = weightOf(sel, a.density), stones = useMemo(() => stoneWeight(o), [o.setting, gemstone])
  const st = o.setting, layout = st && !st.done && st.stones.length + st.prongs.length + st.items.length > 0
  const pattern = o.pattern
  return (
    <Section id="weight" title="Metal weight">
      <Row label="Metal"><select aria-label="Metal" value={a.id} onChange={(e) => setCasting({ alloy: e.target.value })}>{t.alloys.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Row>
      <Row label="Density"><NumberField label="Density" value={a.density} min={0.5} max={25} unit="g/cm³" onCommit={setDensity} /></Row>
      {pattern ? <>
        <Row label={`Weight of '${pattern.name}'`}><span className="value"><b>{mm(grams(pattern.volume, a.density))} g</b></span></Row>
        <p className="hint">This is the enlarged pattern. The weight is that of the finished piece.</p>
        <Row label="Resin or wax for the pattern"><span className="value">{mm(grams(solidOf(o.mesh).volume, t.resin))} g</span></Row>
      </> : w.objects.length ? <>
        <Row label={w.objects.length > 1 ? `Weight of ${w.objects.length} objects` : 'Weight'}><span className="value"><b>{mm(w.grams)} g</b></span></Row>
        <Row label="In other units"><span className="value">{mm(w.grams / GRAMS_PER_DWT)} dwt · {mm(w.grams / GRAMS_PER_OZT, 3)} oz t</span></Row>
        <Row label="Metal volume"><span className="value">{mm(w.volume, 1)} mm³</span></Row>
      </> : null}
      {w.open.length > 0 && <p className="hint">{w.open.map((x) => `'${x.name}'`).join(', ')} is an open surface, so it has no weight.</p>}
      {w.overlap && <p className="hint">Some of these objects may overlap. Join them with a Boolean union for an exact weight.</p>}
      {layout && <p className="hint">Without the seats and prongs that are only laid out. Build them into the metal for the final weight.</p>}
      {(pattern || w.objects.length > 0) && <>
        <Slider label="Extra for sprue and button" unit="%" digits={0} min={0} max={150} value={t.extra} onChange={(extra) => setCasting({ extra })} />
        <Row label="Metal to melt"><span className="value">{mm((pattern ? grams(pattern.volume, a.density) : w.grams) * (1 + t.extra / 100))} g</span></Row>
      </>}
      {stones && <Row label={`${stones.count} stones, ${GEMSTONES[gemstone].label.toLowerCase()}`}><span className="value">{mm(stones.carats)} ct</span></Row>}
      {adding ? <form className="stackform" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { addAlloy(name, density); setAdding(false); setName('') } }}>
        <input className="text" autoFocus aria-label="Name of the alloy" placeholder="Name of the alloy" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <Row label="Density"><NumberField label="Density of the new alloy" value={density} min={0.5} max={25} unit="g/cm³" onCommit={setNew} /></Row>
        <div className="buttons"><button type="button" onClick={() => setAdding(false)}>Cancel</button><button className="primary" disabled={!name.trim()}>Add alloy</button></div>
      </form> : <div className="buttons"><button onClick={() => setAdding(true)}>Own alloy</button>{a.own && <button onClick={() => removeAlloy(a.id)}>Delete this alloy</button>}</div>}
      <p className="hint">Alloys of the same karat differ by a few percent. Enter the density from your supplier for a closer number.</p>
    </Section>
  )
}

function CheckSection({ o, busy }: { o: MeshObject; busy: boolean }) {
  const t = useStore((s) => s.casting)
  useStore((s) => s.castResult)
  const r = currentCasting(o), p = r?.report, [open, setOpen] = useState<number | null>(null)
  const of = (code: number) => p!.spots.filter((x) => x.code === code)
  const goTo = (s: Spot) => { setCasting({ show: 'problems' }); viewport()?.lookAt(s.at) }
  const floor = o.setting?.done && o.setting.stones.length ? o.setting.done.seat.floor : null
  const fits = p && [...p.print.size.slice(0, 2)].sort((a, b) => a - b).every((x, i) => x <= [...t.plate.slice(0, 2)].sort((a, b) => a - b)[i]) && p.print.size[2] <= t.plate[2]
  return <>
    <Section id="castcheck" title="Check before casting">
      <Slider label="Thinnest wall" unit="mm" min={0.2} max={2} value={t.wall} onChange={(wall) => setCasting({ wall })} title="Walls below this are marked" />
      <Slider label="Smallest detail" unit="mm" min={0.1} max={1} value={t.feature} onChange={(feature) => setCasting({ feature })} title="Prongs, letters and fins below this are marked" />
      <Slider label="Narrowest gap" unit="mm" min={0} max={1} value={t.gap} onChange={(gap) => setCasting({ gap })} title="In narrower grooves the investment breaks and polishing does not reach the bottom" />
      <div className="buttons"><button className="primary" disabled={busy} onClick={() => void checkCasting()}>Check for casting</button></div>
      {p ? <>
        {castingStale(r) && <p className="hint">The limits changed since this check.</p>}
        {[1, 2, 3].map((c) => { const list = of(c), n = list.length; return <div key={c}>
          <Row label={`${n || 'No'} ${n === 1 ? CODES[c].one : CODES[c].many}`}><span className="value">{n > 0 && <>{list.some((x) => x.size !== null) && <>from {mm(Math.min(...list.map((x) => x.size ?? 9)))} mm </>}
            <button className="link" onClick={() => setOpen(open === c ? null : c)}>{open === c ? 'Hide' : 'Show'}</button></>}<i className="dot" style={{ background: n ? CODES[c].color : 'var(--ok)' }} /></span></Row>
          {open === c && <div className="chips">{list.map((s, i) => <button key={i} onClick={() => goTo(s)} title={`${mm(s.area)} mm²`}>{s.size === null ? i + 1 : `${mm(s.size)}`}</button>)}</div>}
        </div> })}
        {floor != null && <p className="hint">Under the stones the limit is {mm(floor)} mm, as set when the seats were cut. The metal between stones is measured in Stones.</p>}
        <Row label="Separate pieces"><span className={`value ${p.pieces > 1 ? 'error' : ''}`}>{p.pieces}</span></Row>
        <Row label="Closed hollows"><span className={`value ${p.hollows.length ? 'error' : ''}`}>{p.hollows.length || 'none'}</span></Row>
        {p.hollows.length > 0 && <p className="error">Resin stays trapped in a closed hollow and can crack the mold. Open it with a hole.</p>}
        <Row label="Crossing triangles"><span className={`value ${p.crossings ? 'error' : ''}`}>{p.crossings || 'none'}</span></Row>
        <Segmented label="Show" value={t.show} onChange={(show) => setCasting({ show })} options={[{ value: 'problems', label: 'Problems' }, { value: 'support', label: 'Support' }, { value: 'none', label: 'Off' }]} />
      </> : <p className="hint">Marks thin walls red, thin details orange and narrow gaps purple. Ask your caster for the limits; these are common starting values.</p>}
    </Section>
    <Section id="printing" title="Printing" open={false}>
      <Segmented label="Side up" value={t.upside ? 1 : 0} onChange={(v) => setCasting({ upside: !!v })} options={[{ value: 0, label: 'Biting edge up' }, { value: 1, label: 'Biting edge down' }]} />
      <Slider label="Tilt to the front" unit="°" digits={0} min={-85} max={85} value={t.tilt_front} onChange={(tilt_front) => setCasting({ tilt_front })} />
      <Slider label="Tilt to the side" unit="°" digits={0} min={-85} max={85} value={t.tilt_side} onChange={(tilt_side) => setCasting({ tilt_side })} />
      <Slider label="Support below" unit="°" digits={0} min={10} max={80} value={t.angle} onChange={(angle) => setCasting({ angle })} title="Surfaces flatter than this need support" />
      <div className="buttons"><button disabled={busy} onClick={() => void bestPrintDirection()} title="Little support, and as little as possible on the fitting side">Find a good direction</button></div>
      <div className="xyz"><span>Printer</span>{(['X', 'Y', 'Z'] as const).map((a, i) => <NumberField key={a} label={`Printer ${a}`} digits={0} min={10} max={1000} value={t.plate[i]} onCommit={(v) => setCasting({ plate: t.plate.map((x, k) => (k === i ? v : x)) as [number, number, number] })} />)}</div>
      {p && !castingStale(r) ? <>
        <Row label="Size on the printer"><span className={`value ${fits ? '' : 'error'}`}>{p.print.size.map((x) => mm(x, 1)).join(' × ')} mm</span></Row>
        {!fits && <p className="error">This is larger than the printer.</p>}
        <Row label="Surface to support"><span className="value">{mm(p.print.area, 0)} mm²</span></Row>
        <Row label="On the fitting side"><span className="value">{mm(p.print.inner_area, 0)} mm²</span></Row>
        <Row label="Parts that start in the air"><span className="value">{p.print.island_count || 'none'}</span></Row>
        {p.print.islands.length > 0 && <div className="chips">{p.print.islands.map((at, i) => <button key={i} onClick={() => { setCasting({ show: 'support' }); viewport()?.lookAt(at) }}>{i + 1}</button>)}</div>}
        <p className="hint">Blue in the view needs support. Add the supports in your printer's own software, with the same direction: up is ({buildDirection(t).map((x) => mm(x)).join(', ')}).</p>
      </> : <p className="hint">Press Check for casting to measure this direction.</p>}
    </Section>
  </>
}

function PatternSection({ o, busy }: { o: MeshObject; busy: boolean }) {
  const t = useStore((s) => s.casting), [ordered, setOrdered] = useState(20), [measured, setMeasured] = useState(20), [same, setSame] = useState(t.print[0] === t.print[1] && t.print[1] === t.print[2])
  useEffect(() => { if (same && (t.print[0] !== t.print[1] || t.print[1] !== t.print[2])) setCasting({ print: [t.print[0], t.print[0], t.print[0]] }) }, [same])
  if (o.pattern) return <Section id="pattern" title="Pattern for printing">
    <Row label="Casting shrinkage"><span className="value">{o.pattern.cast} %</span></Row>
    <Row label="Printer X / Y / Z"><span className="value">{o.pattern.print.join(' / ')} %</span></Row>
    <Row label="For polishing"><span className="value">{mm(o.pattern.polish)} mm</span></Row>
    <p className="hint">Made from '{o.pattern.name}'. To change it, select that design, set other values and make the pattern again.</p>
  </Section>
  const e = errorPercent(ordered, measured), use = Number.isFinite(e) && Math.abs(e) < 10 ? Math.round(e * 100) / 100 : null
  const none = !t.cast && !t.polish && !t.print.some((x) => x)
  return (
    <Section id="pattern" title="Pattern for printing">
      <p className="hint">Makes an enlarged copy, so that the finished casting has the size of your design.</p>
      <Slider label="Casting shrinkage" unit="%" min={0} max={5} value={t.cast} onChange={(cast) => setCasting({ cast })} title="How much smaller the raw casting is than the pattern" />
      {same ? <Slider label="Printer comes out smaller by" unit="%" min={-2} max={3} value={t.print[0]} onChange={(v) => setCasting({ print: [v, v, v] })} title="Negative when prints come out larger" />
        : (['X', 'Y', 'Z'] as const).map((a, i) => <Slider key={a} label={`Printer, ${a}`} unit="%" min={-2} max={3} value={t.print[i]} onChange={(v) => setCasting({ print: t.print.map((x, k) => (k === i ? v : x)) as [number, number, number] })} />)}
      <button className="link" onClick={() => setSame(!same)}>{same ? 'Set X, Y and Z separately' : 'Same for all directions'}</button>
      <Slider label="Allowance for polishing" unit="mm" min={0} max={0.3} value={t.polish} onChange={(polish) => setCasting({ polish })} title="Added where a polishing wheel reaches. The fitting side, stone seats and narrow grooves stay as they are" />
      <div className="buttons"><button className="primary" disabled={busy || none} onClick={() => void makePattern()}>Make the pattern</button></div>
      <details><summary>Work it out from a test piece</summary>
        <div className="pair"><NumberField label="Size ordered" value={ordered} min={0.1} max={500} unit="mm" onCommit={setOrdered} /><span>came out as</span><NumberField label="Size measured" value={measured} min={0.1} max={500} unit="mm" onCommit={setMeasured} /></div>
        {use === null ? <p className="error">These sizes are too far apart to be shrinkage.</p> : <><Row label="Smaller by"><span className="value">{mm(use)} %</span></Row>
          <div className="buttons"><button onClick={() => setCasting({ cast: Math.max(0, use) })} disabled={use < 0}>Use for casting</button><button onClick={() => { setSame(true); setCasting({ print: [use, use, use] }) }}>Use for the printer</button></div></>}
      </details>
      <p className="hint">Nothing is assumed: at 0 % the copy keeps its size. Ask your caster whether they already correct for shrinkage, or it is counted twice.</p>
    </Section>
  )
}

function SheetSection({ o }: { o: MeshObject }) {
  const save = async () => {
    const b = await viewport()?.screenshot(), url = b && await new Promise<string>((r) => { const f = new FileReader(); f.onload = () => r(String(f.result)); f.readAsDataURL(b) })
    download(`${o.name.replace(/[\\/:*?"<>|]+/g, '_')} casting sheet.html`, new TextEncoder().encode(castingSheet(o, url || null)) as Uint8Array<ArrayBuffer>)
  }
  return <Section id="sheet" title="For the caster">
    <p className="hint">A page with weight, stones, corrections and the check, with a picture of the current view. Opens in any browser and prints on one sheet.</p>
    <div className="buttons"><button onClick={() => void save()}>Save the casting sheet</button><button onClick={() => set({ dialog: { kind: 'export' } })}>Export the mesh</button></div>
  </Section>
}

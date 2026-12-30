import { useEffect, useMemo } from 'react'
import {
  addFont, autoBeads, backToLayout, buildSetting, changeItem, changeProngs, changeStones, clearProngs, clearStones, currentCheck, fillStones, isLaidOut, loadFonts, loadLogo, misfits, PATTERNS,
  removeItem, removeProngs, removeStones, rowOnCurve, scanOf, selectedItem, setBeads, setGem, setSeat, setStoneTool, setStyle, setTextTool, settingOf, shapedOf, snapAll,
  growShell, stonesAsObject, thickenGrill,
} from '../core/jewelry'
import { GEMS, girdleDepth, seatDepth, seatRadius, STYLES, type LetterMove, type Setting, type Style, type TextItem } from '../core/gems'
import { activeMesh, set, useStore, type SceneObject } from '../core/store'
import { viewport } from '../viewport/instance'
import { mm, NumberField, Row, Section, Segmented, Slider, Toggle } from './controls'

const SIZES = [0.8, 1, 1.2, 1.3, 1.5, 2]

function useMetal() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), busy = useStore((s) => !!s.job)
  const o = activeMesh({ objects, selection }), scan = o?.regions?.kind === 'teeth'
  return { o, busy, setting: settingOf(o), usable: !!o && !scan && !o.setting?.done, scan }
}
function Hint({ o, scan, setting, what }: { o: SceneObject | null; scan: boolean; setting: Setting; what: string }) {
  if (!o) return <p className="hint">Click the grill, or any solid object, to put {what} on it.</p>
  if (scan) return <p className="hint">'{o.name}' is a scan. Click the grill to put {what} on it.</p>
  if (setting.done) return <div className="notice">The seats of '{o.name}' are cut. Its layout can still be changed and built again.
    <button onClick={() => backToLayout(o.id)}>Go to the layout</button></div>
  return null
}

export function StonesPanel() {
  const { o, busy, setting, usable, scan } = useMetal(), t = useStore((s) => s.stoneTool), curve = useStore((s) => s.curve), seat = useStore((s) => s.seat)
  const beads = useStore((s) => s.beads)
  const chosen = setting.stones.filter((x) => t.selected.includes(x.id)), ids = chosen.map((x) => x.id), one = chosen[0]
  const all = (f: (x: (typeof chosen)[0]) => number) => (chosen.every((x) => Math.abs(f(x) - f(one)) < 1e-6) ? f(one) : f(one))
  const onCurve = curve && curve.object === o?.id && curve.points.length > 1, withScan = !!scanOf(o)
  const sizes = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of setting.stones) m.set(s.d.toFixed(2), (m.get(s.d.toFixed(2)) ?? 0) + 1)
    return [...m].sort()
  }, [setting.stones])
  return (
    <>
      <Section id="stones" title="Stones">
        <Hint o={o} scan={!!scan} setting={setting} what="stones" />
        <Row label="Diameter"><NumberField label="Stone diameter" value={t.diameter} min={0.5} max={8} unit="mm" onCommit={(diameter) => setStoneTool({ diameter })} /></Row>
        <div className="chips" role="group" aria-label="Stone sizes">{SIZES.map((d) => <button key={d} aria-pressed={Math.abs(t.diameter - d) < 1e-6} onClick={() => setStoneTool({ diameter: d })}>{d.toFixed(1)}</button>)}</div>
        <Segmented label="Setting" value={seat.style} onChange={(v: Style) => setStyle(v)} options={(Object.keys(STYLES) as Style[]).map((k) => ({ value: k, label: STYLES[k].label, title: STYLES[k].hint }))} />
        <p className="hint">{STYLES[seat.style].hint}</p>
        <Segmented label="Stone tool" value={t.tool} onChange={(tool) => setStoneTool({ tool })} options={[
          { value: 'select', label: 'Select', title: 'Click a stone, drag it to move it' }, { value: 'place', label: 'Place', title: 'Click to place one stone' },
          { value: 'paint', label: 'Paint', title: 'Drag to add stones; Ctrl erases' }, { value: 'erase', label: 'Erase' }]} />
        {(t.tool === 'paint' || t.tool === 'erase') && <Slider label="Brush radius" unit="mm" log min={0.1} max={8} value={t.radius} onChange={(radius) => setStoneTool({ radius })} title="[ and ] change it. Use the smallest size to paint a single line" />}
        <p className="hint">{{ select: 'Click a stone to select it, Shift for more. Drag moves stones along the surface.', place: 'Click on the metal. The stone under the pointer turns red where it does not fit.',
          paint: 'Drag over the metal. Stones line up with their neighbours.', erase: 'Drag over the stones to remove.' }[t.tool]}</p>
      </Section>
      {one && usable && <Section id="stone" title={chosen.length > 1 ? `${chosen.length} selected stones` : 'Selected stone'}>
        <Slider label="Diameter" min={0.5} max={5} unit="mm" value={all((x) => x.d)} onChange={(d) => changeStones('Stone size', ids, (x) => ({ ...x, d }))} />
        <Slider label="Tilt up or down" digits={1} min={-30} max={30} unit="°" value={all((x) => x.tilt[0])} onChange={(v) => changeStones('Tilt', ids, (x) => ({ ...x, tilt: [v, x.tilt[1]] }))} />
        <Slider label="Tilt left or right" digits={1} min={-30} max={30} unit="°" value={all((x) => x.tilt[1])} onChange={(v) => changeStones('Tilt', ids, (x) => ({ ...x, tilt: [x.tilt[0], v] }))} />
        <Slider label="Raise or sink" min={-0.6} max={0.6} unit="mm" value={all((x) => x.lift)} onChange={(lift) => changeStones('Height', ids, (x) => ({ ...x, lift }))} />
        <div className="buttons"><button onClick={() => changeStones('Straighten', ids, (x) => ({ ...x, tilt: [0, 0], lift: 0 }))}>Straighten</button>
          <button onClick={() => removeStones(ids)}>Remove</button></div>
      </Section>}
      <ChartButton />
      <Section id="fill" title="Fill an area">
        <Segmented label="Area" value={t.area} onChange={(area) => setStoneTool({ area })} options={[{ value: 'teeth', label: 'Tooth fronts' }, { value: 'mask', label: 'Masked', title: 'The area painted with the Mask brush' }, { value: 'curve', label: 'In curve', title: 'Inside a closed curve' }]} />
        <Segmented label="Pattern" value={t.pattern} onChange={(pattern) => setStoneTool({ pattern })} options={PATTERNS} />
        <Slider label="Rim" unit="mm" min={0} max={2} value={t.margin} onChange={(margin) => setStoneTool({ margin })} title="Metal between the stones and the edge of the tooth" />
        <Slider label="Between stones" unit="mm" min={0} max={1} value={seat.metal} onChange={(metal) => setSeat({ metal })} title="Smallest metal between two seats" />
        <Toggle label="Fill gaps with smaller stones" checked={t.gaps} onChange={(gaps) => setStoneTool({ gaps })} title="Where the chosen size does not fit, the largest smaller one goes in" />
        {t.gaps && <Slider label="Smallest stone" unit="mm" digits={1} min={0.5} max={Math.max(0.6, t.diameter)} value={Math.min(t.smallest, t.diameter)} onChange={(v) => setStoneTool({ smallest: Math.round(v * 10) / 10 })} />}
        <Toggle label="Only sizes the metal can carry" checked={t.thick} onChange={(thick) => setStoneTool({ thick })} title="Uses a smaller stone where the seat would leave too little metal, and a smaller size for the whole layout when the wall is too thin for the chosen one. When no size fits, the chosen one is placed with a warning" />
        {t.pattern !== 'outline' && <Slider label="Turn the pattern" unit="°" digits={0} min={-90} max={90} value={t.angle} onChange={(angle) => setStoneTool({ angle })} />}
        <div className="buttons">
          {(t.area !== 'teeth' || withScan) && <button className="primary" disabled={!usable || busy} onClick={() => void fillStones()}>{t.area === 'teeth' ? 'Fill all teeth' : 'Fill'}</button>}
          {t.area === 'teeth' && <button className={withScan ? '' : 'primary'} disabled={!usable || busy} onClick={() => viewport()?.fillNext()} title="Then click on the metal">{withScan ? 'Fill one tooth' : 'Fill where I click'}</button>}
        </div>
        <div className="buttons"><button disabled={!usable || busy || !onCurve} onClick={() => void rowOnCurve()} title="Draw a curve on the metal with the Curve tool first">Row on the curve</button>
          <button disabled={!usable || !setting.stones.length} onClick={clearStones}>Remove all</button></div>
      </Section>
      <SeatSection d={one?.d ?? t.diameter} />
      <CheckSection o={o} setting={setting} />
      {setting.stones.length > 0 && <Section id="stone-list" title="Stones used">
        {sizes.map(([d, n]) => <Row key={d} label={`${d} mm`}><span className="value">{n}</span></Row>)}
        <Row label="Total"><span className="value">{setting.stones.length}</span></Row>
        <Toggle label="Show stones on top of the metal" checked={t.raised} onChange={(raised) => setStoneTool({ raised })} title="Off: at their real depth, where the uncut metal hides most of them" />
        <div className="buttons"><button disabled={!usable || busy} onClick={snapAll} title="After the metal was sculpted">Snap to surface</button>
          <button disabled={busy} onClick={() => void stonesAsObject()} title="Adds the stones to the scene as an ordinary object">As an object</button></div>
      </Section>}
      <BuildSection o={o} setting={setting} busy={busy} beads={beads.auto && beads.style !== 'none'} />
    </>
  )
}

function ChartButton() {
  const open = useStore((s) => s.chartOpen)
  return <div className="panel-action"><button className={open ? '' : 'primary'} aria-pressed={open} onClick={() => set({ chartOpen: !open })} title="Every tooth laid flat: place and move stones and prongs there, and the 3D view follows">{open ? 'Close the 2D chart' : 'Edit on a 2D chart'}</button></div>
}

function SeatSection({ d }: { d: number }) {
  const seat = useStore((s) => s.seat), gem = useStore((s) => s.gem)
  const known = Object.entries(GEMS).find(([, g]) => (Object.keys(g.gem) as (keyof typeof gem)[]).every((k) => g.gem[k] === gem[k]))?.[0] ?? 'own'
  return <>
    <Section id="seat" title="Seat" open={false}>
      <Slider label="Table above metal" unit="mm" min={-0.5} max={1.5} value={seat.rise} onChange={(rise) => setSeat({ rise })} title="Moves the girdle up or down. 0 = flush" />
      <Row label={`Girdle below surface (${d.toFixed(2)})`}><span className="value">{mm(girdleDepth(d, gem, seat))} mm</span></Row>
      <Slider label="Seat wider than stone" unit="mm" min={0} max={0.4} value={seat.extra} onChange={(extra) => setSeat({ extra })} title="Added to the stone's diameter" />
      <Slider label="Extra depth" unit="mm" min={0} max={1} value={seat.under} onChange={(under) => setSeat({ under })} title="Room below the point of the stone" />
      <Slider label="Pavilion clearance" unit="mm" min={0} max={0.3} value={seat.clearance} onChange={(clearance) => setSeat({ clearance })} title="Room under the stone, below the ring it rests on" />
      <Slider label="Bearing width" unit="mm" min={0.03} max={0.8} value={seat.bearing} onChange={(bearing) => setSeat({ bearing })} title="Ring of metal that the stone rests on" />
      <Slider label="Casting allowance" unit="mm" min={0} max={0.2} value={seat.allowance} onChange={(allowance) => setSeat({ allowance })} title="Taken off all around, for metal that shrinks or is polished. Ask your caster" />
      <Slider label="Opening at the back" unit="mm" min={0} max={2} value={seat.hole} onChange={(hole) => setSeat({ hole })} title="Diameter of a hole through to the inside, for light and cleaning. 0 = closed" />
      <Slider label="Least metal under" unit="mm" min={0} max={1.5} value={seat.floor} onChange={(floor) => setSeat({ floor })} title="Seats that leave less are marked" />
      <Row label="Seat"><span className="value">{mm(2 * seatRadius(d, seat))} wide, {mm(seatDepth(d, gem, seat))} mm deep</span></Row>
    </Section>
    <Section id="gem" title="Stone proportions" open={false}>
      <Row label="Cut"><select aria-label="Cut" value={known} onChange={(e) => e.target.value !== 'own' && setGem(GEMS[e.target.value].gem)}>
        {Object.entries(GEMS).map(([k, g]) => <option key={k} value={k}>{g.label}</option>)}{known === 'own' && <option value="own">Own proportions</option>}</select></Row>
      {([['table', 'Table', 30, 90], ['crown', 'Crown height', 2, 40], ['girdle', 'Girdle', 0.5, 15], ['pavilion', 'Pavilion depth', 10, 80]] as const).map(([k, label, lo, hi]) =>
        <Slider key={k} label={label} unit="%" digits={1} min={lo} max={hi} value={gem[k] * 100} onChange={(v) => setGem({ [k]: v / 100 })} />)}
      <Row label={`Height at ${d.toFixed(2)} mm`}><span className="value">{mm((gem.crown + gem.girdle + gem.pavilion) * d)} mm</span></Row>
      <p className="hint">In percent of the diameter. Measure a few of your stones with a caliper; suppliers differ.</p>
    </Section>
  </>
}

function CheckSection({ o, setting }: { o: SceneObject | null; setting: Setting }) {
  useStore((s) => s.check); useStore((s) => s.seat); useStore((s) => s.gem)
  const c = currentCheck(o), seat = useStore((s) => s.seat), busy = useStore((s) => !!s.job)
  if (!setting.stones.length || setting.done) return null
  if (!c) return <Section id="stone-check" title="Metal check"><p className="hint">Measuring the metal around the seats…</p></Section>
  const r = c.report, bad = r.through + r.thin
  const which = (f: (i: number) => boolean) => setStoneTool({ selected: setting.stones.filter((_, i) => f(i)).map((s) => s.id), tool: 'select' })
  const shell = o?.regions?.kind === 'shell' ? o.regions : null
  const few = r.wall_typical === null || r.wall_needed === undefined || r.wall_needed <= r.wall_typical + 0.01
  const target = shell?.settings ? Math.ceil((shell.settings.thickness + r.missing) * 20 + 0.2) / 20 : 0
  const more = Math.ceil(r.missing * 20 + 0.2) / 20
  return (
    <Section id="stone-check" title="Metal check">
      <Row label="Wall at the stones"><span className="value">{r.wall_typical === null ? 'solid' : `${mm(r.wall_typical)} mm`}</span></Row>
      <Row label="Least metal under a seat"><span className={`value ${bad ? 'error' : ''}`}>{r.left_min === null || r.left_min > 3 ? 'plenty' : r.left_min <= 0 ? 'none' : `${mm(r.left_min)} mm`}</span></Row>
      <Row label="Least metal between seats"><span className={`value ${r.close ? 'error' : ''}`}>{r.between_min === null || r.between_min > 3 ? 'plenty' : `${mm(Math.max(0, r.between_min))} mm`}</span></Row>
      {bad > 0 ? <div className="notice">
        {r.through > 0 && <>{r.through} of {r.stones} seats break through the metal{r.through_inner ? ', into the fitting surface' : ''}. </>}
        {r.thin > 0 && <>{r.thin} seats leave less than {mm(seat.floor)} mm. </>}
        {few ? 'The metal is thinner at edges and grooves. Move these stones or leave them out.' : <>These stones need a wall of about {mm(r.wall_needed!)} mm; it is {mm(r.wall_typical!)} mm. Use smaller stones, raise the table, or a thicker grill.</>}
        <span className="notice-actions"><button onClick={() => which((i) => c.left[i] < seat.floor - 0.005)}>Select them</button>
          {few && <button onClick={() => removeStones(misfits(o!))}>Leave them out</button>}
          {!few && shell?.settings && shell.covered && !o?.design && target > shell.settings.thickness && target <= 2.5 && <button disabled={busy} onClick={() => void thickenGrill(target)}>Rebuild grill at {mm(target)} mm</button>}
          {!few && shell?.guide && !o?.design && more <= 1.5 && <button disabled={busy} onClick={() => void growShell(more)} title="The side that faces the teeth stays exactly as it is">Thicken the outside by {mm(more)} mm</button>}</span>
      </div> : <p className="hint">Every seat leaves at least {mm(seat.floor)} mm of metal.</p>}
      {r.close > 0 && <div className="notice">{r.overlap ? `${r.overlap} seats cut into each other.` : `${r.close} seats are closer together than ${mm(seat.metal)} mm.`}
        <span className="notice-actions"><button onClick={() => which((i) => c.between[i] < seat.metal - 0.02)}>Select them</button>
          {few && !bad && <button onClick={() => removeStones(misfits(o!))}>Leave out as few as needed</button>}</span></div>}
      <p className="hint">Red: breaks through or overlaps. Orange: too little metal. This measures the model; the caster decides what can be cast and set.</p>
    </Section>
  )
}

function BuildSection({ o, setting, busy }: { o: SceneObject | null; setting: Setting; busy: boolean; beads?: boolean }) {
  const seat = useStore((s) => s.seat)
  if (setting.done && o) {
    const r = setting.done.report
    return <Section id="built" title="Built metal">
      <Row label="Volume"><span className="value">{mm(r.volume_before, 1)} → {mm(r.volume, 1)} mm³</span></Row>
      <Row label="Pieces"><span className={`value ${r.pieces > 1 ? 'error' : ''}`}>{r.pieces}</span></Row>
      <Row label="Closed for export"><span className={`value ${r.watertight ? '' : 'error'}`}>{r.watertight ? 'yes' : 'no'}</span></Row>
      {r.check && r.check.through + r.check.thin > 0 && <p className="error">{r.check.through} seats go through the metal and {r.check.thin} leave less than {mm(setting.done.seat.floor)} mm. Not ready for casting.</p>}
      <div className="buttons"><button onClick={() => void stonesAsObject()} disabled={busy || !setting.stones.length}>Stones as an object</button><button onClick={() => backToLayout(o.id)}>Go to the layout</button></div>
    </Section>
  }
  const ready = isLaidOut(setting), n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`
  return (
    <Section id="build" title="Finish">
      <p className="hint">{ready ? [setting.stones.length && `cuts ${n(setting.stones.length, 'seat')}`, setting.prongs.length && `adds ${n(setting.prongs.length, 'prong')}`, setting.items.length && `works ${n(setting.items.length, 'text')} in`]
        .filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase()) + '.' : 'Nothing is placed yet.'} The metal and this layout are kept, so you can change things and build again.{seat.hole > 0 && ' Seats are open at the back.'}</p>
      <div className="buttons"><button className="primary" disabled={!ready || busy} onClick={() => void buildSetting()}>Build into the metal</button></div>
    </Section>
  )
}

export function ProngsPanel() {
  const { o, busy, setting, usable, scan } = useMetal(), t = useStore((s) => s.prongTool), beads = useStore((s) => s.beads)
  const chosen = setting.prongs.filter((x) => t.selected.includes(x.id)), one = chosen[0], ids = chosen.map((x) => x.id)
  const tool = (v: Partial<typeof t>) => set({ prongTool: { ...t, ...v } }), auto = setting.prongs.filter((p) => p.auto).length
  const thin = setting.prongs.filter((p) => p.d < 0.3).length
  return (
    <>
      <Section id="prongs" title="Prongs and beads">
        <Hint o={o} scan={!!scan} setting={setting} what="prongs" />
        <Segmented label="Prong tool" value={t.tool} onChange={(v) => tool({ tool: v })} options={[{ value: 'select', label: 'Select' }, { value: 'place', label: 'Place one' }]} />
        <p className="hint">{t.tool === 'place' ? 'Click on the metal to place one prong. Drag a prong to move it.' : 'Click a prong to select it, Shift for more. Drag moves it.'}</p>
        <Slider label="Diameter" unit="mm" min={0.2} max={2} value={one?.d ?? t.d} onChange={(d) => (one ? changeProngs('Prong diameter', ids, { d }) : tool({ d }))} />
        <Slider label="Height" unit="mm" min={0.02} max={2} value={one?.h ?? t.h} onChange={(h) => (one ? changeProngs('Prong height', ids, { h }) : tool({ h }))} title="Above the metal" />
        {one && <div className="buttons"><button onClick={() => removeProngs(ids)}>Remove {chosen.length > 1 ? `${chosen.length} prongs` : 'prong'}</button></div>}
        <Segmented label="Shape" value={beads.shape} onChange={(shape) => setBeads({ shape })} options={[{ value: 'round', label: 'Rounded' }, { value: 'taper', label: 'Tapered' }]} />
        {beads.shape === 'taper' && <Slider label="Top width" unit="%" digits={0} min={20} max={100} value={beads.taper * 100} onChange={(v) => setBeads({ taper: v / 100 })} />}
      </Section>
      <ChartButton />
      <Section id="beads" title="For the stones">
        <Segmented label="Kind" value={beads.style} onChange={(style) => setBeads({ style })} options={[{ value: 'none', label: 'None' }, { value: 'shared', label: 'Shared', title: 'One bead holds up to three stones' }, { value: 'own', label: 'Per stone' }]} />
        {beads.style === 'own' && <Slider label="Per stone" digits={0} min={2} max={8} value={beads.count} onChange={(v) => setBeads({ count: Math.round(v) })} />}
        {beads.style !== 'none' && <>
          <Slider label="Bead diameter" unit="mm" min={0.2} max={1.2} value={beads.d} onChange={(d) => setBeads({ d })} />
          <Slider label="Bead height" unit="mm" min={0.02} max={1} value={beads.h} onChange={(h) => setBeads({ h })} />
        </>}
        <Toggle label="Follow the stones" checked={beads.auto} onChange={(v) => setBeads({ auto: v })} title="Places the beads again whenever stones change. Turned off when you move or remove one by hand" />
        <Row label="Beads"><span className="value">{auto} automatic, {setting.prongs.length - auto} by hand</span></Row>
        <div className="buttons"><button className="primary" disabled={!usable || busy || !setting.stones.length} onClick={autoBeads}>Place beads</button>
          <button disabled={!usable || !setting.prongs.length} onClick={() => clearProngs('all')}>Remove all</button></div>
        {thin > 0 && <p className="hint">{thin} beads are thinner than 0.30 mm. Ask your caster whether they will fill.</p>}
        <p className="hint">Beads are cut where they reach over a seat, so stones drop in after casting and the beads are pushed over them.</p>
      </Section>
      <CheckSection o={o} setting={setting} />
      <BuildSection o={o} setting={setting} busy={busy} />
    </>
  )
}

const pickFile = (accept: string, use: (f: File) => void) => {
  const i = document.createElement('input')
  i.type = 'file'
  i.accept = accept
  i.onchange = () => { if (i.files?.[0]) use(i.files[0]) }
  i.click()
}

export function TextPanel() {
  const { o, busy, setting, scan } = useMetal(), t = useStore((s) => s.textTool), fonts = useStore((s) => s.fonts)
  useStore((s) => s.shaped)
  useEffect(() => { if (!fonts.length) void loadFonts() }, [fonts.length])
  const item = setting.done ? null : selectedItem(o), kind = item?.kind ?? t.kind
  /** Change the selected text, or the settings for the next one. */
  const put = (label: string, v: Partial<Pick<TextItem, 'text' | 'font' | 'size' | 'spacing' | 'height' | 'raised' | 'even' | 'angle'>>) => {
    if (item) changeItem(label, item.id, v.text !== undefined ? { ...v, name: v.text, letters: {} } : v)
    const { angle: _, ...rest } = v
    setTextTool(rest)
  }
  const now = item ?? { ...t, angle: 0 }, made = item && o ? shapedOf(o, item) : null
  const letter = item && t.letter !== null && made?.letters[t.letter] ? t.letter : null, own = letter === null ? null : item!.letters[letter] ?? { dx: 0, dy: 0, turn: 0, scale: 1 }
  const move = (v: Partial<LetterMove>) => changeItem('Letter', item!.id, { letters: { ...item!.letters, [letter!]: { ...own!, ...v } } })
  const file = (f: File) => void loadLogo(f, t.invert, t.threshold)
  const groups = [['bundled', 'With the app'], ['own', 'Your fonts'], ['system', 'On this computer']] as const
  return (
    <>
      <Section id="text" title="Text and logos">
        <Hint o={o} scan={!!scan} setting={setting} what="text" />
        {!item && <Segmented label="Kind" value={t.kind} onChange={(k) => setTextTool({ kind: k })} options={[{ value: 'text', label: 'Text' }, { value: 'logo', label: 'Logo' }]} />}
        {kind === 'text' ? <>
          <textarea aria-label="Text" rows={2} maxLength={200} value={now.text} onChange={(e) => put('Text', { text: e.target.value })} />
          <Row label="Font"><select aria-label="Font" value={now.font} onChange={(e) => put('Font', { font: e.target.value })}>
            {!fonts.some((f) => f.id === now.font) && <option value={now.font}>{now.font.replace(/^\w+:|\.\w+$/g, '')}</option>}
            {groups.map(([k, label]) => fonts.some((f) => f.source === k) && <optgroup key={k} label={label}>{fonts.filter((f) => f.source === k).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>)}
          </select></Row>
          <div className="buttons"><button disabled={busy} onClick={() => pickFile('.ttf,.otf,.ttc', (f) => void addFont(f))}>Add a font file</button></div>
        </> : <>
          <div className="buttons"><button className={t.contours || item ? '' : 'primary'} disabled={busy} onClick={() => pickFile('.svg,image/png,image/jpeg,image/webp', file)}>{t.contours || item ? 'Other file' : 'Load SVG or PNG'}</button></div>
          {(t.contours || item) && <Row label="Logo"><span className="value">{item?.name ?? t.logoName}</span></Row>}
          {t.picture && <><Slider label="Threshold" unit="%" digits={0} min={5} max={95} value={t.threshold * 100} onChange={(v) => setTextTool({ threshold: v / 100 })} title="How dark a spot must be to count" />
            <Toggle label="Invert: use the light parts" checked={t.invert} onChange={(invert) => setTextTool({ invert })} />
            <div className="buttons"><button disabled={busy} onClick={() => void loadLogo(t.picture!, t.invert, t.threshold)}>Read the picture again</button></div></>}
        </>}
        <Segmented label="Relief" value={now.raised ? 1 : 0} onChange={(v) => put('Raised or engraved', { raised: !!v })} options={[{ value: 1, label: 'Raised' }, { value: 0, label: 'Engraved' }]} />
        <Slider label={kind === 'logo' ? 'Logo height' : 'Letter height'} unit="mm" log min={0.5} max={25} value={now.size} onChange={(size) => put('Text size', { size })} />
        <Slider label={now.raised ? 'Thickness' : 'Depth'} unit="mm" min={0.1} max={2} value={now.height} onChange={(height) => put('Text thickness', { height })} />
        {kind === 'text' && <Slider label="Letter spacing" unit="mm" min={-1} max={5} value={now.spacing} onChange={(spacing) => put('Letter spacing', { spacing })} />}
        <Slider label="Even out" unit="mm" min={0} max={5} value={now.even} onChange={(even) => put('Even out', { even })} title="Curvature: 0 follows every detail, higher values bridge bumps and grooves under the letters" />
        {!item && !setting.done && o && !scan && <p className="hint">Click on the metal to place {kind === 'logo' ? 'the logo' : 'the text'}. Drag it to move it.</p>}
      </Section>
      {item && <Section id="text-item" title={item.kind === 'logo' ? 'Selected logo' : 'Selected text'}>
        <Slider label="Turn" unit="°" digits={1} min={-180} max={180} value={item.angle} onChange={(angle) => put('Turn text', { angle })} />
        {!made ? <p className="hint">Shaping the letters…</p> : made.error ? <p className="error">{made.error}</p> : <>
          <Row label="Size on the metal"><span className="value">{mm(made.width)} × {mm(made.height)} mm</span></Row>
          <Row label="Thinnest stroke"><span className={`value ${made.thinnest < 0.2 ? 'error' : ''}`}>{mm(made.thinnest)} mm</span></Row>
          <Row label="Stretch by the curve"><span className="value">{(made.stretch * 100).toFixed(1)} %</span></Row>
          {(made.thinnest < 0.2 || item.height < 0.2) && <div className="notice">{made.thinnest < 0.2 ? `Strokes of ${mm(made.thinnest)} mm` : `A ${item.raised ? 'thickness' : 'depth'} of ${mm(item.height)} mm`} may not survive casting and polishing. 0.20 mm is a common lower limit; ask your caster.</div>}
          {made.wall !== null && made.wall < 0.3 && <div className="notice">{made.wall <= 0 ? 'The letters break through to the other side of the metal.' : `Only ${mm(made.wall)} mm of metal is left ${item.raised ? 'behind the foot of the letters' : 'under the letters'}.`}</div>}
          {item.kind === 'text' && <><div className="chips" role="group" aria-label="Letters">{made.letters.map((l, i) => <button key={i} aria-pressed={letter === i} onClick={() => setTextTool({ letter: letter === i ? null : i })}>{l.name}</button>)}</div>
            {own ? <>
              <Slider label="Move sideways" unit="mm" min={-5} max={5} value={own.dx} onChange={(dx) => move({ dx })} />
              <Slider label="Move up" unit="mm" min={-5} max={5} value={own.dy} onChange={(dy) => move({ dy })} />
              <Slider label="Turn letter" unit="°" digits={1} min={-90} max={90} value={own.turn} onChange={(turn) => move({ turn })} />
              <Slider label="Letter size" unit="%" digits={0} min={30} max={250} value={own.scale * 100} onChange={(v) => move({ scale: v / 100 })} />
            </> : <p className="hint">Choose a letter to move, turn or resize it on its own.</p>}</>}
        </>}
        <div className="buttons"><button onClick={() => setTextTool({ selected: null, letter: null })}>Add another</button><button onClick={() => removeItem(item.id)}>Remove</button></div>
      </Section>}
      {setting.items.length > 0 && !setting.done && <Section id="text-list" title="On this metal">
        <div className="buttons stack">{setting.items.map((x) => <button key={x.id} aria-pressed={x.id === item?.id} onClick={() => setTextTool({ selected: x.id, letter: null })}>{x.name.slice(0, 28)}</button>)}</div>
      </Section>}
      <BuildSection o={o} setting={setting} busy={busy} />
    </>
  )
}

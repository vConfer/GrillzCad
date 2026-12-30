import { useEffect } from 'react'
import { applyDesign, backToPlain, changeDesign, fillFrames, frameForStones, loadDesign, lookOf, LOOKS, pickTeeth, PLAIN, plainOf, teethUnder } from '../core/designs'
import { scanOf } from '../core/jewelry'
import { activeMesh, set, useStore } from '../core/store'
import { mm, Row, Section, Slider, Toggle } from './controls'

export function DesignPanel() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), t = useStore((s) => s.designTool), busy = useStore((s) => !!s.job), stone = useStore((s) => s.stoneTool.diameter)
  useStore((s) => s.seat); useStore((s) => s.teeth.numbering)
  const o = activeMesh({ objects, selection }), plain = plainOf(o), scan = scanOf(plain), teeth = teethUnder(plain), mine = t.of === plain?.id
  useEffect(() => loadDesign(o), [o?.id, plain?.id])
  const picked = mine ? t.picked.filter((k) => teeth.some((x) => x.key === k)) : [], d = { ...PLAIN, ...(t.teeth[picked[0]] ?? {}) }, look = lookOf(d)
  const same = picked.every((k) => lookOf({ ...PLAIN, ...t.teeth[k] }) === look), cut = d.face === 'open' || d.face === 'shape' || d.face === 'bars', row = frameForStones(stone)
  const lookName = (k: number) => LOOKS.find((l) => l.id === lookOf({ ...PLAIN, ...t.teeth[k] }))!.label + ((t.teeth[k]?.fang ?? 0) > 0 ? ' and fang' : '')
  return (
    <>
      <Section id="design-teeth" title="Teeth">
        {!o ? <p className="hint">Click the grill to give its teeth a design.</p>
          : o.regions?.kind === 'teeth' ? <p className="hint">'{o.name}' is a scan. Click the grill to give its teeth a design.</p>
          : !plain ? <p className="hint">{o.design ? 'The grill this design was made from was deleted. Undo can bring it back.' : 'The seats of this grill are cut. Go back to its layout to change the design.'}</p>
          : <>
            {teeth.length > 0 && <div className="chips" role="group" aria-label="Teeth to design">{teeth.map((x) => <button key={x.key} aria-pressed={picked.includes(x.key)} aria-label={`Tooth ${x.name}: ${lookName(x.key)}`} title={lookName(x.key)}
              onClick={(e) => pickTeeth(e.shiftKey || e.ctrlKey || e.metaKey ? (picked.includes(x.key) ? picked.filter((k) => k !== x.key) : [...picked, x.key]) : [x.key])}>{x.name}</button>)}
              <button onClick={() => pickTeeth(picked.length === teeth.length ? [] : teeth.map((x) => x.key))}>{picked.length === teeth.length ? 'None' : 'All'}</button></div>}
            <p className="hint">{scan ? 'Click a tooth here or on the grill. Shift picks more.' : 'This metal has no scan, so click the front of each tooth on it. Shift picks more.'}</p>
            {!scan && teeth.length > 0 && <div className="buttons"><button onClick={() => set({ designTool: { ...t, spots: {}, picked: [], teeth: {} } })}>Start over</button></div>}
          </>}
      </Section>
      {plain && picked.length > 0 && <>
        <Section id="design-look" title={picked.length > 1 ? `Look of ${picked.length} teeth` : `Look of tooth ${teeth.find((x) => x.key === picked[0])?.name}`}>
          <div className="chips looks" role="group" aria-label="Look">{LOOKS.map((l) => <button key={l.id} aria-pressed={same && look === l.id} title={l.hint} onClick={() => changeDesign(l.v)}>{l.label}</button>)}</div>
          {cut && <>
            <Slider label="Frame width" unit="mm" min={0.4} max={4} value={d.frame} onChange={(frame) => changeDesign({ frame })} title="Metal between the opening and the edge of the front" />
            {Math.abs(d.frame - row) > 0.01 && <div className="buttons"><button onClick={() => changeDesign({ frame: row })}>{mm(row)} mm, for a row of {mm(stone)} mm stones</button></div>}
            {d.frame < 0.7 && <div className="notice">Frames under about 0.70 mm bend easily once cast. Ask your caster.</div>}
          </>}
          {(d.face === 'open' || d.face === 'bars') && <Slider label="Round corners" unit="mm" min={0} max={3} value={d.corner} onChange={(corner) => changeDesign({ corner })} />}
          {d.face === 'bars' && <>
            <Slider label="Number of bars" digits={0} min={1} max={8} value={d.bars} onChange={(v) => changeDesign({ bars: Math.round(v) })} />
            <Slider label="Bar width" unit="mm" min={0.3} max={2.5} value={d.bar} onChange={(bar) => changeDesign({ bar })} />
            <Slider label="Turn the bars" unit="°" digits={0} min={-90} max={90} value={d.angle} onChange={(angle) => changeDesign({ angle })} />
            <Toggle label="Crossing bars" checked={d.cross} onChange={(cross) => changeDesign({ cross })} />
          </>}
          {d.face === 'shape' && <>
            <Slider label="Size" unit="%" digits={0} min={20} max={100} value={d.size} onChange={(size) => changeDesign({ size })} title="100 is the largest that keeps the frame" />
            <Slider label="Turn" unit="°" digits={0} min={-180} max={180} value={d.turn} onChange={(turn) => changeDesign({ turn })} />
            <Slider label="Move sideways" unit="mm" min={-4} max={4} value={d.dx} onChange={(dx) => changeDesign({ dx })} />
            <Slider label="Move up" unit="mm" min={-4} max={4} value={d.dy} onChange={(dy) => changeDesign({ dy })} />
            <p className="hint">Shapes are upright in the mouth, so on an upper arch they stand upside down here.</p>
          </>}
          {cut && <Slider label="Rounded edge" unit="mm" min={0} max={0.4} value={d.soft} onChange={(soft) => changeDesign({ soft })} title="Radius of the edge around the opening" />}
          {d.face === 'texture' && <>
            <Slider label="Depth" unit="mm" min={0.05} max={0.8} value={d.depth} onChange={(depth) => changeDesign({ depth })} title="Goes into the metal, so the grill gets no thicker" />
            <Slider label="Pattern size" unit="mm" min={0.5} max={4} value={d.scale} onChange={(scale) => changeDesign({ scale })} />
            <Slider label="Plain rim" unit="mm" min={0} max={2} value={d.rim} onChange={(rim) => changeDesign({ rim })} />
          </>}
        </Section>
        {scan && <Section id="design-fang" title="Fang">
          <Slider label="Longer by" unit="mm" min={0} max={8} value={d.fang} onChange={(fang) => changeDesign({ fang })} title="Draws the biting edge out to a point. 0 = no fang" />
          {d.fang > 0 && <><Slider label="Slimness" min={0.7} max={3} value={d.sharp} onChange={(sharp) => changeDesign({ sharp })} />
            <p className="hint">The tip is solid metal beyond the biting edge. The app cannot see the other jaw: check that the mouth closes.</p></>}
        </Section>}
      </>}
      {plain && <Section id="design-make" title="Make it">
        <div className="buttons"><button className="primary" disabled={busy || !teeth.length} onClick={() => void applyDesign()}>{o?.design ? 'Update the design' : 'Make the design'}</button>
          {o?.design && <button onClick={backToPlain}>Plain grill</button>}</div>
        {o?.design ? <>
          {o.design.report.filter((x) => x.open_mm2 || x.fang).map((x) => <Row key={x.key} label={`Tooth ${teeth.find((z) => z.key === x.key)?.name ?? x.key}`}><span className="value">{[x.open_mm2 && `${mm(x.open_mm2, 1)} mm² open`, x.longer && `${mm(x.longer, 1)} mm longer`].filter(Boolean).join(', ')}</span></Row>)}
          <div className="buttons"><button disabled={busy} onClick={() => void fillFrames()} title="One even row around each opening, and the whole front of closed teeth">Fill the fronts with stones</button></div>
        </> : <p className="hint">The plain grill is kept. You can change the design and make it again at any time.</p>}
      </Section>}
    </>
  )
}

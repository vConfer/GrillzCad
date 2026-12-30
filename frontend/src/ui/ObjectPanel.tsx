import { Link2, Unlink2 } from 'lucide-react'
import { Euler, MathUtils, Matrix4, Vector3 } from 'three'
import { useMemo, useState } from 'react'
import { analyzeObject, autoOrient, centreOrigin, mergeSelected, meshTool, mirrorSelected, moveTo, repair, resizeTo, rotateBy, rotateTo, separateParts, update, worldBox } from '../core/actions'
import type { ExportReport } from '../core/api'
import { MATERIALS, type MaterialId } from '../core/materials'
import { activeMesh, selectedMeshes, useStore } from '../core/store'
import { mm, NumberField, Row, Section, Segmented, Slider, Toggle } from './controls'
import { edgeFinish } from '../core/dental'
import { GrillReport } from './DentalPanels'
import { Report } from './Report'
import { statsOf } from './ToolPanel'

const AXES = ['X', 'Y', 'Z'] as const

export function ObjectPanel() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection)
  const revision = useStore((s) => s.revision)
  const o = activeMesh({ objects, selection }), many = selectedMeshes({ objects, selection }).length
  const [linked, setLinked] = useState(true)
  const box = useMemo(() => (o ? worldBox([o]) : null), [o, revision])
  const [mirrorCopy, setMirrorCopy] = useState(false)
  if (!o || !box) return null
  const ids = selectedMeshes({ objects, selection }).map((x) => x.id)
  const e = new Euler().setFromRotationMatrix(new Matrix4().fromArray(o.matrix))
  const degrees = [e.x, e.y, e.z].map(MathUtils.radToDeg) as [number, number, number]
  const size = o.mesh.geometry.boundingBox!.getSize(new Vector3()).toArray(), s = statsOf(o.mesh)
  return (
    <>
      <GrillReport />
      <Section id="object" title={many > 1 ? `${o.name} (last of ${many})` : o.name}>
        <div className="xyz">
          <span /><b className="axis-X">X</b><b className="axis-Y">Y</b><b className="axis-Z">Z</b>
          <span>Centre</span>{AXES.map((a, i) => <NumberField key={a} label={`Centre ${a}`} value={box.center.getComponent(i)} onCommit={(v) => moveTo(o.id, i as 0, v)} />)}
          <span>Rotation</span>{AXES.map((a, i) => <NumberField key={a} label={`Rotation ${a}`} digits={1} value={degrees[i]}
            onCommit={(v) => rotateTo(o.id, degrees.map((d, k) => (k === i ? v : d)) as [number, number, number])} />)}
          <span>Size<button className="icon mini" aria-pressed={linked} onClick={() => setLinked(!linked)} aria-label="Keep proportions" title={linked ? 'Proportions are kept' : 'Each axis changes separately'}>
            {linked ? <Link2 size={13} /> : <Unlink2 size={13} />}</button></span>
          {AXES.map((a, i) => <NumberField key={a} label={`Size ${a}`} value={size[i]} min={0.001} onCommit={(v) => resizeTo(o.id, i as 0, v, linked)} />)}
        </div>
        <Row label="Surface area"><span className="value">{mm(s.area, 1)} mm²</span></Row>
        <Row label="Volume">{s.open ? <span className="hint">open surface, no volume</span> : <span className="value">{mm(s.volume, 1)} mm³</span>}</Row>
        <Row label="Material"><select aria-label="Material" value={o.material} onChange={(ev) => update('Material', ids, { material: ev.target.value as MaterialId, finish: null })}>
          {Object.entries(MATERIALS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}</select></Row>
        <Toggle label="Show flat triangles" checked={o.flat} onChange={(flat) => update('Shading', ids, { flat })} />
      </Section>
      <Section id="arrange" title="Orient and mirror" open={false}>
        <div className="buttons"><button onClick={() => void autoOrient(o.id)} title="Lays an arch flat: biting edge up (Y), front teeth forward (Z)">Auto orient arch</button>
          <button onClick={() => void centreOrigin(o.id)} title="Puts the symmetry centre in the middle of the object">Centre origin</button></div>
        <div className="buttons three">{AXES.map((a, i) => <button key={a} onClick={() => rotateBy(i as 0, 90)}>Turn 90° {a}</button>)}</div>
        <div className="buttons three">{AXES.map((a, i) => <button key={a} onClick={() => void mirrorSelected(i as 0, mirrorCopy ? 'world' : 'object', mirrorCopy)}>Mirror {a}</button>)}</div>
        <Toggle label="Mirror a copy across the world centre" checked={mirrorCopy} onChange={setMirrorCopy} />
      </Section>
      <ThicknessPanel key={`t${o.id}`} id={o.id} open={s.open} />
      <EdgePanel key={`e${o.id}`} id={o.id} />
      <MeshPanel key={o.id} id={o.id} triangles={o.mesh.triangleCount} many={many} />
    </>
  )
}

function ThicknessPanel({ id, open }: { id: string; open: boolean }) {
  const [wall, setWall] = useState(1), [distance, setDistance] = useState(0.3), [detail, setDetail] = useState(0.15)
  const [side, setSide] = useState<'outside' | 'inside' | 'both'>('outside')
  const busy = useStore((s) => !!s.job)
  return (
    <Section id="thickness" title="Offset and thickness" open={false}>
      {open ? <>
        <Slider label="Thickness" unit="mm" min={0.1} max={5} value={wall} onChange={setWall} />
        <Segmented label="Side" value={side} onChange={setSide} options={[{ value: 'outside', label: 'Outside' }, { value: 'both', label: 'Both' }, { value: 'inside', label: 'Inside' }]} />
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('solidify', 'Solidify', { thickness: wall, side, detail }, id)} title="Turns an open surface into a solid sheet">Solidify</button></div>
      </> : <>
        <Slider label="Wall" unit="mm" min={0.2} max={5} value={wall} onChange={setWall} />
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('hollow', 'Hollow', { wall, detail }, id)} title="Leaves a wall of this thickness; the outside does not change">Hollow</button></div>
        <Slider label="Offset" unit="mm" min={-3} max={3} value={distance} onChange={setDistance} title="Positive grows, negative shrinks" />
        <div className="buttons"><button disabled={busy || Math.abs(distance) < 0.01} onClick={() => void meshTool('offset', 'Offset', { distance, detail }, id)}>Offset surface</button></div>
      </>}
      <Slider label="Detail" unit="mm" log min={0.05} max={0.5} value={detail} onChange={setDetail} title="Smaller is finer and slower" />
    </Section>
  )
}

function EdgePanel({ id }: { id: string }) {
  const [style, setStyle] = useState<'round' | 'chamfer' | 'bevel'>('round'), [size, setSize] = useState(0.3), [second, setSecond] = useState(0.15)
  const [angle, setAngle] = useState(30), [masked, setMasked] = useState(false), busy = useStore((s) => !!s.job)
  return (
    <Section id="edges" title="Edges" open={false}>
      <Segmented label="Edge finish" value={style} onChange={setStyle} options={[{ value: 'round', label: 'Round' }, { value: 'chamfer', label: 'Chamfer' }, { value: 'bevel', label: 'Bevel' }]} />
      <Slider label={style === 'round' ? 'Radius' : style === 'chamfer' ? 'Chamfer size' : 'On the upper face'} unit="mm" min={0.05} max={3} value={size} onChange={setSize} />
      {style === 'bevel' && <Slider label="On the lower face" unit="mm" min={0.05} max={3} value={second} onChange={setSecond} />}
      {style !== 'round' && <Slider label="Edges sharper than" unit="°" digits={0} min={10} max={90} value={angle} onChange={setAngle} />}
      <Toggle label="Only under the mask" checked={masked} onChange={setMasked} title="Paint with the Mask brush first" />
      <div className="buttons"><button disabled={busy} onClick={() => void edgeFinish(id, { style, size, second, angle, masked })}>Apply to edges</button></div>
      <p className="hint">{style === 'round' ? 'Rounds every outer edge and rebuilds the surface with fine triangles.' : 'Cuts a flat along sharp outer edges, exactly. For scans and sculpted shapes use Round.'}</p>
    </Section>
  )
}

function MeshPanel({ id, triangles, many }: { id: string; triangles: number; many: number }) {
  const [voxel, setVoxel] = useState(0.2), [keep, setKeep] = useState(50), [edge, setEdge] = useState(0.15)
  const [hole, setHole] = useState(20), [allHoles, setAllHoles] = useState(false), [weld, setWeld] = useState(0), [debris, setDebris] = useState(2)
  const [report, setReport] = useState<{ version: string; r: ExportReport } | null>(null)
  const busy = useStore((s) => !!s.job)
  const version = useStore((s) => { const m = s.objects.find((o) => o.id === id)?.mesh; return `${m?.geometry.uuid}:${m?.version}` })
  const check = async () => { const r = await analyzeObject(id); if (r) setReport({ version, r }) }
  return (
    <>
      <Section id="repair" title="Check and repair" open={false}>
        <div className="buttons"><button className="primary" disabled={busy} onClick={() => void check()}>Check mesh</button></div>
        {report && (report.version === version ? <Report r={report.r} /> : <p className="hint">The mesh changed since the last check.</p>)}
        <h4>Repair</h4>
        <Toggle label="Close every hole" checked={allHoles} onChange={setAllHoles} title="Also closes the open base of a scan with a flat cap" />
        {!allHoles && <Slider label="Close holes up to" unit="mm" log digits={1} min={0.5} max={400} value={hole} onChange={setHole} title="Length around the hole" />}
        <Slider label="Remove loose parts under" unit="%" digits={1} min={0} max={50} value={debris} onChange={setDebris} title="Share of the largest part’s surface" />
        <Slider label="Join points closer than" unit="mm" digits={3} min={0} max={0.1} value={weld} onChange={setWeld} title="0 joins only identical points" />
        <div className="buttons"><button disabled={busy} onClick={() => void repair({ fill_holes: true, max_hole_mm: allHoles ? null : hole, min_part_percent: debris, weld_mm: weld, fix_normals: true }, id)}>Repair</button></div>
      </Section>
      <Section id="resolution" title="Resolution" open={false}>
        <Slider label="Voxel size" unit="mm" log min={0.05} max={2} value={voxel} onChange={setVoxel} />
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('voxel_remesh', 'Voxel remesh', { voxel_mm: voxel }, id)}
          title="Rebuilds the surface with even triangles and merges overlapping parts. Edges sharper than the voxel size become rounded.">Voxel remesh</button></div>
        <Slider label="Keep triangles" unit="%" digits={0} min={1} max={99} value={keep} onChange={setKeep} />
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('decimate', 'Reduce', { target_triangles: Math.round((triangles * keep) / 100) }, id)}>Reduce to {Math.round((triangles * keep) / 100).toLocaleString('en-US')}</button></div>
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('subdivide', 'Subdivide', { smooth: true }, id)} title="4 times the triangles and a smoother shape">Subdivide smooth</button>
          <button disabled={busy} onClick={() => void meshTool('subdivide', 'Subdivide', { smooth: false }, id)} title="4 times the triangles, same shape">Subdivide sharp</button></div>
        <Slider label="Refine masked area to" unit="mm" log min={0.02} max={1} value={edge} onChange={setEdge} />
        <div className="buttons"><button disabled={busy} onClick={() => void meshTool('refine_masked', 'Refine masked area', { edge_mm: edge }, id)} title="Paint with the Mask brush first">Refine masked area</button></div>
        <h4>Parts</h4>
        <div className="buttons"><button disabled={busy} onClick={() => void separateParts()} title="One object per disconnected piece">Separate parts</button>
          <button disabled={busy || many < 2} onClick={() => void mergeSelected()} title="Puts the selected objects into one without a boolean">Merge</button></div>
      </Section>
    </>
  )
}

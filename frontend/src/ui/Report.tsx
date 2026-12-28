import { CircleCheck, TriangleAlert } from 'lucide-react'
import type { ExportReport } from '../core/api'
import { mm } from './controls'

export function Report({ r, name }: { r: ExportReport; name?: string }) {
  const ok = !r.problems.length
  return (
    <div className={`report ${ok ? 'ok' : 'bad'}`}>
      <div className="report-title">{ok ? <CircleCheck size={16} /> : <TriangleAlert size={16} />}
        {name && <b>{name}</b>}<span>{ok ? 'Closed solid, no crossings found' : 'Not ready for manufacturing'}</span></div>
      {[...r.problems, ...r.warnings].length > 0 && <ul>{r.problems.map((p) => <li key={p}>{p}</li>)}{r.warnings.map((p) => <li key={p} className="soft">{p}</li>)}</ul>}
      <div className="report-size">{r.size.map((x) => mm(x)).join(' × ')} mm · {r.triangles.toLocaleString('en-US')} triangles{r.volume !== null && ` · ${mm(Math.abs(r.volume), 1)} mm³`}</div>
    </div>
  )
}

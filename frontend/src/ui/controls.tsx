import { ChevronDown } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

export const mm = (x: number, digits = 2) => (Math.abs(x) < 0.5 * 10 ** -digits ? 0 : x).toFixed(digits)
export const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} M` : n >= 1e4 ? `${(n / 1e3).toFixed(0)} k` : n.toLocaleString('en-US'))

export function Section({ title, children, open = true, id, aside }: {
  title: string; children: ReactNode; open?: boolean; id: string; aside?: ReactNode
}) {
  const key = `gcad.section.${id}`
  const [isOpen, setOpen] = useState(() => { const v = localStorage.getItem(key); return v === null ? open : v === '1' })
  const toggle = () => { setOpen(!isOpen); localStorage.setItem(key, isOpen ? '0' : '1') }
  return (
    <section className={`section ${isOpen ? 'open' : ''}`}>
      <header>
        <button className="section-title" aria-expanded={isOpen} onClick={toggle}>
          <ChevronDown size={14} className="chevron" />{title}
        </button>
        {aside}
      </header>
      {isOpen && <div className="section-body">{children}</div>}
    </section>
  )
}

/** Number box that commits on Enter or when it loses focus. Accepts a decimal comma. */
export function NumberField({ value, onCommit, digits = 2, unit, label, min, max, disabled }: {
  value: number; onCommit: (v: number) => void; digits?: number; unit?: string; label: string; min?: number; max?: number; disabled?: boolean
}) {
  const shown = mm(value, digits)
  const [text, setText] = useState(shown)
  const editing = useRef(false)
  useEffect(() => { if (!editing.current) setText(shown) }, [shown])
  const commit = () => {
    editing.current = false
    const v = parseFloat(text.replace(',', '.'))
    if (!Number.isFinite(v) || text === shown) return setText(shown)
    onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)))
    setText(shown) // replaced by the new value as soon as it arrives
  }
  return (
    <label className="number">
      <span className="sr">{label}</span>
      <input type="text" inputMode="decimal" value={text} disabled={disabled} aria-label={label}
        onFocus={(e) => { editing.current = true; e.target.select() }}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { setText(shown); editing.current = false; e.currentTarget.blur() }
        }} />
      {unit && <span className="unit">{unit}</span>}
    </label>
  )
}

export function Slider({ label, value, onChange, min, max, unit, digits = 2, log, title }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; unit?: string; digits?: number
  /** logarithmic scale, for sizes */ log?: boolean; title?: string
}) {
  const id = useId()
  const to = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min))
  const from = (t: number) => (log ? min * (max / min) ** t : min + t * (max - min))
  const t = Math.min(1, Math.max(0, to(value)))
  return (
    <div className="slider" title={title}>
      <label htmlFor={id}>{label}</label>
      <NumberField label={`${label} value`} value={value} min={min} max={max} digits={digits} unit={unit} onCommit={onChange} />
      <input id={id} type="range" min={0} max={1} step={0.002} value={t} style={{ '--t': t } as React.CSSProperties}
        onChange={(e) => onChange(Number(from(Number(e.target.value)).toFixed(digits + 1)))} />
    </div>
  )
}

export function Toggle({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="toggle" title={title}>
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; label: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={o.value === value} title={o.title} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  )
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="row"><span className="row-label">{label}</span><div className="row-value">{children}</div></div>
}

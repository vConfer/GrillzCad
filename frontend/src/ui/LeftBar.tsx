import {
  Axis3d, Eraser, FoldVertical, Hand, Maximize2, MousePointer2, Move, Paintbrush, Plus, RotateCw, Ruler,
  Shrink, Slice, Sparkles, SquaresSubtract, Stamp, UnfoldHorizontal, Layers2, Waves, Expand, Minimize2, Scissors, VenetianMask,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { set, useStore, type Mode } from '../core/store'
import { BRUSH_INFO, BRUSHES, type BrushId } from '../sculpt/brushes'

type Icon = ComponentType<{ size?: number }>
const TOOLS: { mode: Mode; label: string; key: string; icon: Icon }[] = [
  { mode: 'select', label: 'Select', key: 'Q', icon: MousePointer2 },
  { mode: 'translate', label: 'Move', key: 'W', icon: Move },
  { mode: 'rotate', label: 'Rotate', key: 'E', icon: RotateCw },
  { mode: 'scale', label: 'Scale', key: 'R', icon: Maximize2 },
  { mode: 'measure', label: 'Measure', key: 'M', icon: Ruler },
  { mode: 'boolean', label: 'Boolean', key: 'B', icon: SquaresSubtract },
  { mode: 'slice', label: 'Slice', key: 'X', icon: Slice },
]
const BRUSH_ICONS: Record<BrushId, Icon> = {
  clay: Layers2, draw: Paintbrush, smooth: Waves, flatten: FoldVertical, inflate: Expand, deflate: Shrink, move: Axis3d,
  grab: Hand, crease: UnfoldHorizontal, pinch: Minimize2, trim: Scissors, scrape: Eraser, polish: Sparkles, mask: VenetianMask, stamp: Stamp,
}

export function LeftBar() {
  const mode = useStore((s) => s.mode), brush = useStore((s) => s.brush)
  return (
    <nav className="leftbar" aria-label="Tools">
      <button className="tool" onClick={() => set({ dialog: { kind: 'shape' } })} title="Add a shape (A)"><Plus size={18} /><span>Add</span></button>
      <hr />
      {TOOLS.map(({ mode: m, label, key, icon: I }) => (
        <button key={m} className="tool" aria-pressed={mode === m} onClick={() => set({ mode: m, preview: null })} title={`${label} (${key})`}>
          <I size={18} /><span>{label}</span>
        </button>
      ))}
      <hr />
      <div className="tool-heading">Sculpt</div>
      {BRUSHES.map((b) => {
        const I = BRUSH_ICONS[b]
        return (
          <button key={b} className="tool" aria-pressed={mode === 'sculpt' && brush === b} title={BRUSH_INFO[b].hint}
            aria-label={`${BRUSH_INFO[b].label} brush`} onClick={() => set({ mode: 'sculpt', brush: b, preview: null })}>
            <I size={18} /><span>{BRUSH_INFO[b].label}</span>
          </button>
        )
      })}
    </nav>
  )
}

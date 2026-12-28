import { duplicateSelected, groupSelected, isolateSelected, removeSelected, toggleVisible, ungroupSelected } from '../core/actions'
import { saveProject } from '../core/project'
import { get, redo, set, setBrush, setView, undo, type Mode } from '../core/store'
import { viewport } from '../viewport/instance'
import { chooseFile, toggleFullscreen } from './TopBar'
import { lookFrom, type ViewName } from './ViewCube'

const MODES: Record<string, Mode> = { q: 'select', w: 'translate', e: 'rotate', r: 'scale', s: 'sculpt', m: 'measure', b: 'boolean', x: 'slice',
  t: 'teeth', g: 'grill', c: 'curve', k: 'cut', j: 'fit', v: 'section' }
const SIDES: ViewName[] = ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom']

export function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement
  if (get().dialog || t.matches('input:not([type=range]):not([type=checkbox]), select, textarea')) return
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey
  const done = () => e.preventDefault()
  if (ctrl) {
    if (k === 'z') { done(); if (viewport()?.idle) (e.shiftKey ? redo : undo)() }
    else if (k === 'y') { done(); if (viewport()?.idle) redo() }
    else if (k === 's') { done(); if (get().objects.length) void saveProject() }
    else if (k === 'o') { done(); set({ dialog: { kind: 'open' } }) }
    else if (k === 'i') { done(); chooseFile() }
    else if (k === 'e') { done(); if (get().objects.length) set({ dialog: { kind: 'export' } }) }
    else if (k === 'd') { done(); void duplicateSelected() }
    else if (k === 'g') { done(); (e.shiftKey ? ungroupSelected : groupSelected)() }
    else if (k === 'a') { done(); set({ selection: get().objects.filter((o) => o.mesh).map((o) => o.id) }) }
    return
  }
  if (e.altKey) return
  if (MODES[k]) return set({ mode: MODES[k], preview: null })
  if (k >= '1' && k <= '6' && k.length === 1) return lookFrom(SIDES[Number(k) - 1])
  switch (k) {
    case 'a': return set({ dialog: { kind: 'shape' } })
    case 'f': return viewport()?.focus()
    case 'o': return setView({ projection: get().view.projection === 'perspective' ? 'orthographic' : 'perspective' })
    case '[': case ']': {
      if (get().mode === 'teeth') {
        const { teeth } = get()
        return set({ teeth: { ...teeth, radius: Math.min(8, Math.max(0.2, teeth.radius * (k === '[' ? 1 / 1.15 : 1.15))) } })
      }
      if (get().mode === 'fit') {
        const { fit } = get()
        return set({ fit: { ...fit, radius: Math.min(8, Math.max(0.2, fit.radius * (k === '[' ? 1 / 1.15 : 1.15))) } })
      }
      const b = get().brushes[get().brush]
      return setBrush({ radius: Math.min(20, Math.max(0.1, b.radius * (k === '[' ? 1 / 1.15 : 1.15))) })
    }
    case 'h': return get().selection.forEach(toggleVisible)
    case 'i': return isolateSelected()
    case 'delete': case 'backspace': return removeSelected()
    case '?': return set({ dialog: { kind: 'shortcuts' } })
    case 'f11': done(); return toggleFullscreen()
    case 'tab': {
      if (t !== document.body && t.tagName !== 'CANVAS') return // keep Tab for moving between controls
      done()
      const p = get().panels, on = !(p.left || p.right)
      return set({ panels: { left: on, right: on } })
    }
    case 'enter': return get().mode === 'cut' ? viewport()?.closeOutline() : undefined
    case 'escape':
      if (viewport()?.cancelPending()) return
      if (get().preview) return set({ preview: null, boolean: { ...get().boolean, live: false } })
      return set({ mode: 'select' })
  }
}

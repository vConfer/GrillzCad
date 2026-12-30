import { Box, Copy, Eye, EyeOff, Focus, Folder, FolderPlus, Lock, LockOpen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { duplicateSelected, groupSelected, isolateSelected, removeSelected, toggleVisible, ungroupSelected, update } from '../core/actions'
import { commit, isVisible, set, useStore, type SceneObject } from '../core/store'
import { count, Section } from './controls'

export function ScenePanel() {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection)
  const none = !selection.length, group = selection.some((id) => objects.find((o) => o.id === id)?.type === 'group')
  return (
    <Section id="scene" title="Scene">
      {objects.length ? (
        <ul className="tree" onDragOver={(e) => e.preventDefault()} onDrop={(e) => drop(e, null)}>
          {objects.filter((o) => !o.parent).map((o) => <Item key={o.id} o={o} depth={0} />)}
        </ul>
      ) : <p className="empty">Nothing here yet. Import a scan or add a shape.</p>}
      <div className="icon-row">
        <button className="icon" disabled={none} onClick={() => void duplicateSelected()} aria-label="Duplicate" title="Duplicate (Ctrl+D)"><Copy size={15} /></button>
        <button className="icon" disabled={none} onClick={group ? ungroupSelected : groupSelected} aria-label={group ? 'Ungroup' : 'Group'} title={group ? 'Ungroup (Ctrl+Shift+G)' : 'Group (Ctrl+G)'}><FolderPlus size={15} /></button>
        <button className="icon" disabled={!objects.length} onClick={isolateSelected} aria-label="Isolate" title="Show only the selection, or everything again (I)"><Focus size={15} /></button>
        <button className="icon push" disabled={none} onClick={removeSelected} aria-label="Delete" title="Delete (Del)"><Trash2 size={15} /></button>
      </div>
    </Section>
  )
}

function drop(e: React.DragEvent, parent: string | null) {
  const id = e.dataTransfer.getData('gcad/object')
  if (!id) return
  e.preventDefault()
  e.stopPropagation()
  const { objects } = useStore.getState()
  for (let p = parent; p; p = objects.find((o) => o.id === p)?.parent ?? null) if (p === id) return // not into itself
  if (objects.find((o) => o.id === id)?.parent === parent) return
  commit('Move in the scene list', (all) => all.map((o) => (o.id === id ? { ...o, parent } : o)))
}

function Item({ o, depth }: { o: SceneObject; depth: number }) {
  const objects = useStore((s) => s.objects), selection = useStore((s) => s.selection), mode = useStore((s) => s.mode)
  const [editing, setEditing] = useState(false)
  const selected = selection.includes(o.id), order = selection.indexOf(o.id)
  const pick = (e: React.MouseEvent) => {
    const many = e.ctrlKey || e.metaKey || e.shiftKey || (mode === 'boolean' && e.detail > 0)
    set({ selection: !many ? [o.id] : selected ? selection.filter((x) => x !== o.id) : [...selection, o.id] })
  }
  return (
    <li>
      <div className={`item ${selected ? 'selected' : ''} ${isVisible(objects, o) ? '' : 'dim'}`} style={{ paddingLeft: 6 + depth * 14 }}
        draggable={!editing} onDragStart={(e) => e.dataTransfer.setData('gcad/object', o.id)}
        onDragOver={(e) => o.type === 'group' && e.preventDefault()} onDrop={(e) => o.type === 'group' && drop(e, o.id)}>
        {o.type === 'group' ? <Folder size={14} /> : <Box size={14} />}
        {editing ? (
          <input autoFocus className="rename" defaultValue={o.name} aria-label="Name" onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = o.name; e.currentTarget.blur() } }}
            onBlur={(e) => { setEditing(false); const name = e.target.value.trim(); if (name && name !== o.name) update('Rename', [o.id], { name }) }} />
        ) : (
          <button className="item-name" aria-pressed={selected} onClick={pick} onDoubleClick={() => setEditing(true)} title={`${o.name} (double-click to rename)`}>
            {o.name}
          </button>
        )}
        {mode === 'boolean' && selected && <span className="badge">{order === 0 ? 'base' : 'tool'}</span>}
        {o.mesh && !(mode === 'boolean' && selected) && <span className="tris">{count(o.mesh.triangleCount)}</span>}
        <button className={`icon mini ${o.locked ? 'on' : ''}`} onClick={() => update(o.locked ? 'Unlock' : 'Lock', [o.id], { locked: !o.locked })}
          aria-label={o.locked ? `Unlock ${o.name}` : `Lock ${o.name}`} title={o.locked ? 'Unlock' : 'Lock'}>{o.locked ? <Lock size={13} /> : <LockOpen size={13} />}</button>
        <button className="icon mini" onClick={() => toggleVisible(o.id)} aria-label={o.visible ? `Hide ${o.name}` : `Show ${o.name}`} title={o.visible ? 'Hide' : 'Show'}>
          {o.visible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
      </div>
      {o.type === 'group' && <ul>{objects.filter((c) => c.parent === o.id).map((c) => <Item key={c.id} o={c} depth={depth + 1} />)}</ul>}
    </li>
  )
}

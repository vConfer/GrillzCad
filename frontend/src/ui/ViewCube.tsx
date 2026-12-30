import { useEffect, useRef } from 'react'
import { viewport } from '../viewport/instance'

const Q = Math.PI / 2
/** name, camera yaw and pitch, CSS transform of the face */
export const VIEWS = {
  Front: [0, 0, 'translateZ(27px)'], Back: [Math.PI, 0, 'rotateY(180deg) translateZ(27px)'],
  Right: [Q, 0, 'rotateY(90deg) translateZ(27px)'], Left: [-Q, 0, 'rotateY(-90deg) translateZ(27px)'],
  Top: [0, Q, 'rotateX(90deg) translateZ(27px)'], Bottom: [0, -Q, 'rotateX(-90deg) translateZ(27px)'],
} as const
export type ViewName = keyof typeof VIEWS
export const lookFrom = (v: ViewName) => viewport()?.lookFrom(VIEWS[v][0], VIEWS[v][1])

/** Orientation cube. Follows the camera; clicking a face looks at that side. */
export function ViewCube() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let id = 0, last = ''
    const loop = () => {
      id = requestAnimationFrame(loop)
      const c = viewport()?.controls
      if (!c || !ref.current) return
      const t = `rotateX(${(-c.pitch * 180) / Math.PI}deg) rotateY(${(-c.yaw * 180) / Math.PI}deg)`
      if (t !== last) ref.current.style.transform = last = t
    }
    loop()
    return () => cancelAnimationFrame(id)
  }, [])
  return (
    <div className="viewcube"><div className="cube" ref={ref}>
      {(Object.keys(VIEWS) as ViewName[]).map((v) => <button key={v} style={{ transform: VIEWS[v][2] }} onClick={() => lookFrom(v)} aria-label={`${v} view`}>{v}</button>)}
    </div></div>
  )
}

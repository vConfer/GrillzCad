/** Cross-sections: the outline where a plane cuts a mesh. */
import { Box3, Matrix4, Plane, ShapeUtils, Vector2, Vector3 } from 'three'
import type { MeshData } from './meshData'
import type { SceneObject, SectionTool } from './store'

export interface SectionPlane {
  origin: Vector3; normal: Vector3
  /** directions in the plane: to the right and up in the drawing */
  right: Vector3; up: Vector3
}
/** Upright planes contain the vertical; their angle is measured from straight ahead (+Z). Flat ones are horizontal. */
export function planeOf(s: Pick<SectionTool, 'kind' | 'angle' | 'at'>): SectionPlane {
  const a = (s.angle * Math.PI) / 180, origin = new Vector3(...s.at)
  if (s.kind === 'flat') return { origin, normal: new Vector3(0, 1, 0), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }
  const right = new Vector3(Math.sin(a), 0, Math.cos(a)), up = new Vector3(0, 1, 0)
  return { origin, normal: right.clone().cross(up).negate(), right, up }
}

const cache = new WeakMap<MeshData, { key: string; out: Outline2D[] }>()
/** Outlines of an object, computed once per plane and shape. */
export function outlinesOf(o: SceneObject & { mesh: MeshData }, s: SectionTool): Outline2D[] {
  const key = [s.kind, s.angle, ...s.at, o.mesh.shapeVersion, ...o.matrix].join(), hit = cache.get(o.mesh)
  if (hit?.key === key) return hit.out
  const out = sliceMesh(o.mesh, o.matrix, planeOf(s))
  cache.set(o.mesh, { key, out })
  return out
}

/** One outline in drawing coordinates (mm from the plane's origin). */
export interface Outline2D { points: [number, number][]; closed: boolean }

export function sliceMesh(mesh: MeshData, matrix: number[], plane: SectionPlane): Outline2D[] {
  const m = new Matrix4().fromArray(matrix), inv = m.clone().invert()
  const local = new Plane().setFromNormalAndCoplanarPoint(plane.normal, plane.origin).applyMatrix4(inv)
  const { positions: p, index } = mesh, n = mesh.vertexCount
  const height = (v: number) => local.normal.x * p[v * 3] + local.normal.y * p[v * 3 + 1] + local.normal.z * p[v * 3 + 2] + local.constant || 1e-12
  // Every crossed mesh edge gives one point. Triangles link two of them, so the outline is exact and has no gaps.
  const links = new Map<number, [number, number]>()
  const link = (a: number, b: number) => {
    const l = links.get(a)
    if (!l) links.set(a, [b, -1])
    else if (l[1] < 0) l[1] = b
  }
  mesh.bvh.shapecast({
    intersectsBounds: (box: Box3) => local.intersectsBox(box),
    intersectsRange: (offset: number, count: number) => {
      for (let t = offset * 3; t < (offset + count) * 3; t += 3) {
        const v = [index[t], index[t + 1], index[t + 2]], h = v.map((x) => height(x) > 0)
        if (h[0] === h[1] && h[1] === h[2]) continue
        const cut: number[] = []
        for (let k = 0; k < 3; k++) if (h[k] !== h[(k + 1) % 3]) {
          const a = v[k], b = v[(k + 1) % 3]
          cut.push(Math.min(a, b) * n + Math.max(a, b))
        }
        link(cut[0], cut[1]); link(cut[1], cut[0])
      }
      return false
    },
  })
  const q = new Vector3(), point = (key: number): [number, number] => {
    const b = key % n, a = (key - b) / n, s = height(a), t = s / (s - height(b))
    q.set(...[0, 1, 2].map((k) => p[a * 3 + k] + (p[b * 3 + k] - p[a * 3 + k]) * t) as [number, number, number]).applyMatrix4(m).sub(plane.origin)
    return [q.dot(plane.right), q.dot(plane.up)]
  }
  const out: Outline2D[] = [], done = new Set<number>()
  const walk = (start: number) => {
    const points: [number, number][] = []
    let at = start, from = -1
    while (at >= 0 && !done.has(at)) {
      done.add(at)
      points.push(point(at))
      const [a, b] = links.get(at)!, next = a === from ? b : a
      from = at
      at = next
    }
    if (points.length > 1) out.push({ points, closed: at === start && points.length > 2 })
  }
  for (const [k, l] of links) if (l[1] < 0 && !done.has(k)) walk(k) // open ends first
  for (const k of links.keys()) if (!done.has(k)) walk(k)
  return out
}

const area = (p: [number, number][]) => p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + (x * b - a * y) / 2 }, 0)
const inside = ([x, y]: [number, number], p: [number, number][]) => {
  let c = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c
  }
  return c
}
/** Closed outlines as filled areas with holes. */
export function filled(outlines: Outline2D[]) {
  const loops = outlines.filter((o) => o.closed && Math.abs(area(o.points)) > 1e-6).map((o) => o.points)
  const depth = loops.map((l, i) => loops.filter((o, j) => j !== i && inside(l[0], o)).length)
  return loops.flatMap((outer, i) => (depth[i] % 2 ? [] : [{ outer, holes: loops.filter((h, j) => depth[j] === depth[i] + 1 && inside(h[0], outer)) }]))
}
export const sectionArea = (outlines: Outline2D[]) =>
  filled(outlines).reduce((s, x) => s + Math.abs(area(x.outer)) - x.holes.reduce((a, h) => a + Math.abs(area(h)), 0), 0)

/** Triangles, in world space, that close the cut through a solid. */
export function capTriangles(outlines: Outline2D[], plane: SectionPlane): number[] {
  const out: number[] = [], v = new Vector3()
  for (const { outer, holes } of filled(outlines)) {
    const contour = outer.map((p) => new Vector2(...p)), inner = holes.map((h) => h.map((p) => new Vector2(...p)))
    if (ShapeUtils.isClockWise(contour)) contour.reverse()
    for (const h of inner) if (!ShapeUtils.isClockWise(h)) h.reverse()
    const all = [...contour, ...inner.flat()]
    for (const t of ShapeUtils.triangulateShape(contour, inner)) for (const i of t) {
      v.copy(plane.origin).addScaledVector(plane.right, all[i].x).addScaledVector(plane.up, all[i].y)
      out.push(v.x, v.y, v.z)
    }
  }
  return out
}

/** Closest point on the outlines, for measuring in the drawing. */
export function snapToOutline(x: number, y: number, outlines: Outline2D[], reach: number): [number, number] | null {
  let best = reach, hit: [number, number] | null = null
  for (const { points: p, closed } of outlines) {
    for (let i = closed ? 0 : 1; i < p.length; i++) {
      const [ax, ay] = p[(i + p.length - 1) % p.length], [bx, by] = p[i], dx = bx - ax, dy = by - ay
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      const d = Math.hypot(ax + t * dx - x, ay + t * dy - y)
      if (d < best) { best = d; hit = [ax + t * dx, ay + t * dy] }
    }
  }
  return hit
}

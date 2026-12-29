/** Shortest way between two points along the surface of a mesh. */
import { Vector3 } from 'three'
import type { MeshData } from './meshData'

type V3 = [number, number, number]

/** Vertices of the shortest path along the edges, by A*. Null when the points lie on separate pieces. */
function edgePath(m: MeshData, from: number, to: number): number[] | null {
  const { positions: p, index, adjacency: { start, list } } = m, n = m.vertexCount
  const cost = new Float32Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n)
  const dist = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2])
  // binary heap of [key, vertex]
  const keys: number[] = [], items: number[] = []
  const push = (k: number, v: number) => {
    let i = keys.length
    keys.push(k); items.push(v)
    while (i && keys[(i - 1) >> 1] > k) { const q = (i - 1) >> 1; keys[i] = keys[q]; items[i] = items[q]; i = q }
    keys[i] = k; items[i] = v
  }
  const pop = () => {
    const top = items[0], k = keys.pop()!, v = items.pop()!
    if (keys.length) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= keys.length) break
        if (c + 1 < keys.length && keys[c + 1] < keys[c]) c++
        if (keys[c] >= k) break
        keys[i] = keys[c]; items[i] = items[c]; i = c
      }
      keys[i] = k; items[i] = v
    }
    return top
  }
  cost[from] = 0
  push(dist(from, to), from)
  while (keys.length) {
    const v = pop()
    if (done[v]) continue
    done[v] = 1
    if (v === to) break
    for (let k = start[v]; k < start[v + 1]; k++) for (let c = 0; c < 3; c++) {
      const w = index[list[k] * 3 + c]
      if (done[w]) continue
      const d = cost[v] + dist(v, w)
      if (d < cost[w]) { cost[w] = d; prev[w] = v; push(d + dist(w, to), w) }
    }
  }
  if (!done[to]) return null
  const out = [to]
  while (out[out.length - 1] !== from) out.push(prev[out[out.length - 1]])
  return out.reverse()
}

const lengthOf = (q: Vector3[]) => q.reduce((a, x, i) => (i ? a + x.distanceTo(q[i - 1]) : 0), 0)
function resample(q: Vector3[], n: number): Vector3[] {
  const total = lengthOf(q), out = [q[0].clone()]
  let i = 1, at = 0
  for (let k = 1; k < n - 1; k++) {
    const want = (total * k) / (n - 1)
    while (i < q.length - 1 && at + q[i].distanceTo(q[i - 1]) < want) { at += q[i].distanceTo(q[i - 1]); i++ }
    out.push(q[i - 1].clone().lerp(q[i], Math.min(1, (want - at) / Math.max(q[i].distanceTo(q[i - 1]), 1e-9))))
  }
  out.push(q[q.length - 1].clone())
  return out
}

const nearestCorner = (m: MeshData, face: number, at: Vector3) => {
  const p = new Vector3()
  return [0, 1, 2].map((c) => m.index[face * 3 + c]).reduce((a, b) =>
    (p.fromArray(m.positions, b * 3).distanceTo(at) < new Vector3().fromArray(m.positions, a * 3).distanceTo(at) ? b : a))
}

/**
 * a and b lie on the mesh, in its own coordinates. The path along the edges is pulled tight on the
 * surface, so it does not depend on how the triangles run.
 */
export function surfacePath(m: MeshData, a: V3, b: V3): { points: V3[]; length: number } | null {
  const A = new Vector3(...a), B = new Vector3(...b), hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const corner = (p: Vector3) => { m.bvh.closestPointToPoint(p, hit); return nearestCorner(m, hit.faceIndex, p) }
  const way = edgePath(m, corner(A), corner(B))
  if (!way) return null
  let q = [A, ...way.map((v) => new Vector3().fromArray(m.positions, v * 3)), B]
  const n = Math.min(500, Math.max(8, Math.ceil(lengthOf(q) / 0.15))), mid = new Vector3()
  q = resample(q, n)
  const facing = (face: number) => {
    const [x, y, z] = [0, 1, 2].map((c) => new Vector3().fromArray(m.positions, m.index[face * 3 + c] * 3))
    return y.sub(x).cross(z.sub(x)).normalize()
  }
  // Neighbours on opposite sides of a wall would mean that the way goes through it.
  const normals = q.map((x) => { m.bvh.closestPointToPoint(x, hit); return facing(hit.faceIndex) })
  const turn = (x: Vector3, i: number) => Math.min(x.dot(normals[i - 1]), x.dot(normals[i + 1]))
  const push = 2 / (1 + Math.sin(Math.PI / n)) - 0.1
  for (let k = 0; k < 4 * n; k++) {
    let moved = 0
    for (const odd of [0, 1]) for (let i = 1 + odd; i < n - 1; i += 2) {
      mid.copy(q[i - 1]).add(q[i + 1]).multiplyScalar(0.5).sub(q[i])
      // faster than going to the middle, as long as the steps are small
      mid.multiplyScalar(k % 8 === 7 ? 1 : push).add(q[i])
      if (!m.bvh.closestPointToPoint(mid, hit)) continue
      const side = facing(hit.faceIndex)
      if (turn(side, i) < Math.min(-0.5, turn(normals[i], i))) continue
      normals[i] = side
      moved = Math.max(moved, hit.point.distanceTo(q[i]))
      q[i].copy(hit.point)
    }
    if (moved < 2e-5) break
  }
  // straight pieces cut the corners a little: follow the surface between the points as well
  const out = [q[0]]
  const follow = (a: Vector3, b: Vector3, deep: number) => {
    const c = a.clone().add(b).multiplyScalar(0.5)
    if (deep < 6 && m.bvh.closestPointToPoint(c, hit) && hit.distance > 1e-3) {
      const on = hit.point.clone()
      if (on.distanceTo(a) + on.distanceTo(b) < 1.6 * a.distanceTo(b)) { follow(a, on, deep + 1); follow(on, b, deep + 1); return }
    }
    out.push(b)
  }
  for (let i = 1; i < n; i++) follow(q[i - 1], q[i], 0)
  return { points: out.map((x) => x.toArray() as V3), length: lengthOf(out) }
}

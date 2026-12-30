/**
 * The sculpting kernel. Works on a MeshData in object coordinates (mm) and has no
 * knowledge of the screen, so it can be tested without a browser.
 *
 * Every dab: find vertices with the BVH, move them, refit only the visited part of
 * the BVH, and recompute normals only around the moved vertices.
 */
import { Box3, Vector3 } from 'three'
import { CONTAINED, INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
import type { MeshData } from '../core/meshData'
import type { BrushId, BrushSettings } from './brushes'
import { stampHeight } from './brushes'
import { falloff } from './falloff'
import { sampleStamp } from './stamps'

type V3 = [number, number, number]

export interface Dab {
  center: Vector3
  /** surface normal under the pointer */
  normal: Vector3
  /** from the surface towards the camera */
  view: Vector3
  /** camera up, orients stamps */
  up: Vector3
  /** pointer movement for drag brushes: total for grab, since the last dab for move */
  delta?: Vector3
  /** 0..1 */
  pressure: number
  invert: boolean
}

export interface StrokeRecord {
  kind: 'shape' | 'mask' | 'label'
  vertices: Uint32Array
  before: Float32Array
  after: Float32Array
}

export type SymmetryAxes = [boolean, boolean, boolean]

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

class Growing {
  data = new Uint32Array(4096)
  length = 0
  push(v: number) {
    if (this.length === this.data.length) {
      const d = new Uint32Array(this.data.length * 2)
      d.set(this.data)
      this.data = d
    }
    this.data[this.length++] = v
  }
}

interface Region { count: number; vertices: Uint32Array; weights: Float32Array; nodes: Set<number> }

export class SculptKernel {
  private seen: Uint32Array       // per-vertex stamps, compared with a running counter
  private seenFace: Uint32Array
  private pass = 0
  private touched: Uint8Array     // vertex already recorded in this stroke
  private record = new Growing()
  private before: number[] | Float32Array = []
  private kind: StrokeRecord['kind'] = 'shape'
  private anchors: Region[] = []
  private anchorPos: Float32Array[] = []
  private trimPlanes: { p: V3; n: V3 }[] = []

  /** Vertices with this label never move (the fitting surface of a grill). 0 = nothing is locked. */
  guard = 0

  constructor(readonly mesh: MeshData) {
    this.seen = new Uint32Array(mesh.vertexCount)
    this.seenFace = new Uint32Array(mesh.triangleCount)
    this.touched = new Uint8Array(mesh.vertexCount)
  }

  private store(kind: StrokeRecord['kind']) {
    return kind === 'mask' ? this.mesh.mask : kind === 'label' ? this.mesh.labels : this.mesh.positions
  }

  begin(brush: BrushId | 'label') {
    this.kind = brush === 'mask' || brush === 'label' ? brush : 'shape'
    this.record.length = 0
    this.before = new Float32Array(4096 * 3)
    this.anchors = []
    this.anchorPos = []
    this.trimPlanes = []
  }

  /** Finish the stroke. Returns null when nothing changed. */
  end(): StrokeRecord | null {
    const n = this.record.length
    const vertices = this.record.data.slice(0, n)
    for (let i = 0; i < n; i++) this.touched[vertices[i]] = 0
    if (!n) return null
    const size = this.kind === 'shape' ? 3 : 1, src = this.store(this.kind)
    const after = new Float32Array(n * size)
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) after[i * size + k] = src[vertices[i] * size + k]
    const before = (this.before as Float32Array).slice(0, n * size)
    this.mesh.updateBounds()
    return { kind: this.kind, vertices, before, after }
  }

  /** Give every vertex under the brush a label. Surfaces facing away are left alone. */
  paintLabel(center: Vector3, normal: Vector3, radius: number, label: number) {
    const g = this.query(center.toArray(), radius, normal.toArray(),
      { falloff: 'flat', hardness: 0, frontOnly: true } as BrushSettings, false)
    for (let i = 0; i < g.count; i++) {
      const v = g.vertices[i]
      if (g.weights[i] < 0.5 || this.mesh.labels[v] === label) continue
      this.save(v)
      this.mesh.labels[v] = label
      this.mesh.markDirty(v)
    }
  }

  /** Apply a dab, repeated for every combination of symmetry planes through the object origin. */
  dab(brush: BrushId, s: BrushSettings, d: Dab, symmetry: SymmetryAxes) {
    const pressureIntensity = s.pressureIntensity ? d.pressure : 1
    const radius = s.radius * (s.pressureRadius ? 0.3 + 0.7 * d.pressure : 1)
    const strength = s.intensity * pressureIntensity
    let copy = 0
    const grabs: { c: V3; n: V3; delta: V3 }[] = []
    for (let m = 0; m < 8; m++) {
      if (((m & 1) && !symmetry[0]) || ((m & 2) && !symmetry[1]) || ((m & 4) && !symmetry[2])) continue
      const f = (v: Vector3): V3 => [m & 1 ? -v.x : v.x, m & 2 ? -v.y : v.y, m & 4 ? -v.z : v.z]
      // an odd number of mirrors also mirrors the stamp picture
      const mirrored = ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1)) % 2 === 1
      const delta: V3 = d.delta ? f(d.delta) : [0, 0, 0]
      if (brush === 'grab') {
        grabs.push({ c: f(d.center), n: f(d.normal), delta: d.invert ? [-delta[0], -delta[1], -delta[2]] : delta })
        continue
      }
      this.one(brush, s, copy++, radius, strength, d.invert, f(d.center), f(d.normal), f(d.view), f(d.up),
        delta, mirrored)
    }
    if (grabs.length) this.grab(s, radius, strength, grabs)
  }

  // ---- region ---------------------------------------------------------------
  private query(c: V3, r: number, n: V3, s: BrushSettings, useMask: boolean): Region {
    const { positions: p, normals, index, mask, labels, bvh } = this.mesh, guard = useMask ? this.guard : 0
    const pass = ++this.pass
    const vertices = new Growing()
    const weights: number[] = []
    const nodes = new Set<number>()
    const r2 = r * r
    const visit = (offset: number, count: number) => {
      for (let i = offset * 3, l = (offset + count) * 3; i < l; i++) {
        const v = index[i]
        if (this.seen[v] === pass) continue
        this.seen[v] = pass
        if (guard && labels[v] === guard) continue
        const o = v * 3
        const dx = p[o] - c[0], dy = p[o + 1] - c[1], dz = p[o + 2] - c[2]
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 >= r2) continue
        let w = falloff(s.falloff, s.hardness, Math.sqrt(d2) / r)
        if (useMask) w *= 1 - mask[v]
        if (s.frontOnly) w *= smoothstep(-0.25, 0.15, normals[o] * n[0] + normals[o + 1] * n[1] + normals[o + 2] * n[2])
        if (w <= 0) continue
        vertices.push(v)
        weights.push(w)
      }
      return false
    }
    bvh.shapecast({
      intersectsBounds: (box: Box3, _leaf: boolean, _score: number | undefined, _depth: number, node: number) => {
        const { min, max } = box
        let near = 0, far = 0
        for (let k = 0; k < 3; k++) {
          const lo = min.getComponent(k) - c[k], hi = max.getComponent(k) - c[k]
          if (lo > 0) near += lo * lo
          else if (hi < 0) near += hi * hi
          far += Math.max(lo * lo, hi * hi)
        }
        if (near > r2) return NOT_INTERSECTED
        nodes.add(node)
        return far <= r2 ? CONTAINED : INTERSECTED
      },
      intersectsRange: visit,
    })
    return { count: vertices.length, vertices: vertices.data, weights: Float32Array.from(weights), nodes }
  }

  /** Weighted average position and normal of a region. */
  private plane(g: Region, fallback: V3): { p: V3; n: V3 } {
    const { positions: p, normals: nn } = this.mesh
    const a = [0, 0, 0], n = [0, 0, 0]
    let sum = 0
    for (let i = 0; i < g.count; i++) {
      const o = g.vertices[i] * 3, w = g.weights[i]
      sum += w
      for (let k = 0; k < 3; k++) { a[k] += p[o + k] * w; n[k] += nn[o + k] * w }
    }
    const l = Math.hypot(n[0], n[1], n[2])
    return {
      p: [a[0] / sum, a[1] / sum, a[2] / sum],
      n: l > 1e-6 * sum ? [n[0] / l, n[1] / l, n[2] / l] : fallback,
    }
  }

  private save(v: number) {
    if (this.touched[v]) return
    this.touched[v] = 1
    const size = this.kind === 'shape' ? 3 : 1
    const at = this.record.length * size
    let b = this.before as Float32Array
    if (at + size > b.length) {
      const g = new Float32Array(b.length * 2)
      g.set(b)
      this.before = b = g
    }
    const src = this.store(this.kind)
    for (let k = 0; k < size; k++) b[at + k] = src[v * size + k]
    this.record.push(v)
  }

  /** Average of the neighbours. Border vertices only look along the border, so open edges keep their line. */
  private neighbourAverage(v: number, p: Float32Array, out: V3): boolean {
    const { adjacency: { start, list }, index, border } = this.mesh
    let x = 0, y = 0, z = 0, n = 0
    if (!border[v]) {
      for (let k = start[v]; k < start[v + 1]; k++) {
        const f = list[k] * 3
        for (let c = 0; c < 3; c++) {
          const u = index[f + c]
          if (u === v) continue
          x += p[u * 3]; y += p[u * 3 + 1]; z += p[u * 3 + 2]; n++
        }
      }
    } else {
      for (let k = start[v]; k < start[v + 1]; k++) {
        const f = list[k] * 3
        for (let c = 0; c < 3; c++) {
          const u = index[f + c]
          if (u === v) continue
          let shared = 0
          for (let j = start[v]; j < start[v + 1]; j++) {
            const g = list[j] * 3
            if (index[g] === u || index[g + 1] === u || index[g + 2] === u) shared++
          }
          if (shared === 1) { x += p[u * 3]; y += p[u * 3 + 1]; z += p[u * 3 + 2]; n++ }
        }
      }
    }
    if (!n) return false
    out[0] = x / n; out[1] = y / n; out[2] = z / n
    return true
  }

  /** One smoothing pass: move by `amount` x weight towards (or, if negative, away from) the neighbours. */
  private relax(g: Region, amount: number) {
    const p = this.mesh.positions
    const next = new Float32Array(g.count * 3)
    const avg: V3 = [0, 0, 0]
    for (let i = 0; i < g.count; i++) {
      const o = g.vertices[i] * 3
      const ok = this.neighbourAverage(g.vertices[i], p, avg)
      const w = ok ? amount * g.weights[i] : 0
      for (let k = 0; k < 3; k++) next[i * 3 + k] = p[o + k] + (avg[k] - p[o + k]) * w
    }
    for (let i = 0; i < g.count; i++) p.set(next.subarray(i * 3, i * 3 + 3), g.vertices[i] * 3)
  }

  // ---- brushes --------------------------------------------------------------
  private one(brush: BrushId, s: BrushSettings, copy: number, r: number, strength: number, invert: boolean,
    c: V3, normal: V3, view: V3, up: V3, delta: V3, mirrored: boolean) {
    const { positions: p, normals: nn, mask } = this.mesh
    const sign = invert ? -1 : 1

    const g = this.query(c, r, normal, s, brush !== 'mask')
    if (!g.count) return
    for (let i = 0; i < g.count; i++) this.save(g.vertices[i])

    if (brush === 'mask') {
      for (let i = 0; i < g.count; i++) {
        const v = g.vertices[i]
        mask[v] = Math.min(1, Math.max(0, mask[v] + sign * strength * g.weights[i] * 0.5))
        this.mesh.markDirty(v)
      }
      return
    }

    const area = this.plane(g, normal)
    const dir = s.direction === 'view' ? view : area.n
    const push = (amount: number, ownNormal: boolean) => {
      for (let i = 0; i < g.count; i++) {
        const o = g.vertices[i] * 3, w = g.weights[i] * amount
        for (let k = 0; k < 3; k++) p[o + k] += (ownNormal ? nn[o + k] : dir[k]) * w
      }
    }
    /** signed height of a vertex over a plane */
    const height = (o: number, q: V3, n: V3) => (p[o] - q[0]) * n[0] + (p[o + 1] - q[1]) * n[1] + (p[o + 2] - q[2]) * n[2]
    const toPlane = (q: V3, n: V3, amount: number, sides: 'both' | 'above' | 'below') => {
      for (let i = 0; i < g.count; i++) {
        const o = g.vertices[i] * 3
        const h = height(o, q, n)
        if ((sides === 'above' && h <= 0) || (sides === 'below' && h >= 0)) continue
        const m = -h * Math.min(1, amount * g.weights[i])
        for (let k = 0; k < 3; k++) p[o + k] += n[k] * m
      }
    }
    const gather = (amount: number) => {
      for (let i = 0; i < g.count; i++) {
        const o = g.vertices[i] * 3
        const d: V3 = [c[0] - p[o], c[1] - p[o + 1], c[2] - p[o + 2]]
        const along = d[0] * area.n[0] + d[1] * area.n[1] + d[2] * area.n[2]
        for (let k = 0; k < 3; k++) p[o + k] += (d[k] - area.n[k] * along) * amount * g.weights[i]
      }
    }

    switch (brush) {
      case 'draw':
        push(sign * strength * r * 0.08, s.direction === 'vertex')
        break
      case 'inflate':
        push(sign * strength * r * 0.08, true)
        break
      case 'deflate':
        push(-sign * strength * r * 0.08, true)
        break
      case 'clay': {
        // raise towards a plane floating just above the surface, so valleys fill before peaks grow
        const lift = sign * strength * r * 0.16
        const q: V3 = [area.p[0] + dir[0] * lift, area.p[1] + dir[1] * lift, area.p[2] + dir[2] * lift]
        for (let i = 0; i < g.count; i++) {
          const o = g.vertices[i] * 3
          const h = height(o, q, dir) * sign
          if (h >= 0) continue
          const m = sign * Math.min(-h, Math.abs(lift)) * g.weights[i] * 0.6
          for (let k = 0; k < 3; k++) p[o + k] += (s.direction === 'vertex' ? nn[o + k] : dir[k]) * m
        }
        break
      }
      case 'smooth':
        if (invert) this.relax(g, -0.3 * strength)
        else for (let i = 0, n = 1 + Math.round(strength * 4); i < n; i++) this.relax(g, Math.min(1, 0.3 + strength * 0.7))
        break
      case 'polish':
        // Taubin smoothing: a shrinking pass followed by a slightly stronger growing pass
        if (invert) this.relax(g, -0.2 * strength)
        else for (let i = 0; i < 3; i++) { this.relax(g, 0.5 * strength); this.relax(g, -0.53 * strength) }
        break
      case 'flatten':
        toPlane(area.p, area.n, sign * strength * 0.35, 'both')
        break
      case 'scrape':
        toPlane(area.p, area.n, strength * 0.5, invert ? 'below' : 'above')
        break
      case 'trim': {
        const plane = (this.trimPlanes[copy] ??= area)
        toPlane(plane.p, plane.n, strength, invert ? 'below' : 'above')
        break
      }
      case 'pinch':
        gather(sign * strength * 0.12)
        break
      case 'crease':
        gather(strength * 0.1)
        push(-sign * strength * r * 0.1, s.direction === 'vertex')
        break
      case 'move':
        for (let i = 0; i < g.count; i++) {
          const o = g.vertices[i] * 3, w = g.weights[i] * sign * Math.min(1, strength * 2)
          for (let k = 0; k < 3; k++) p[o + k] += delta[k] * w
        }
        break
      case 'stamp': {
        // local frame on the surface: v = camera up projected onto it, u = to the right
        const d = up[0] * dir[0] + up[1] * dir[1] + up[2] * dir[2]
        let v: V3 = [up[0] - dir[0] * d, up[1] - dir[1] * d, up[2] - dir[2] * d]
        let l = Math.hypot(...v)
        if (l < 1e-3) { v = Math.abs(dir[0]) < 0.9 ? [0, dir[2], -dir[1]] : [-dir[2], 0, dir[0]]; l = Math.hypot(...v) }
        v = [v[0] / l, v[1] / l, v[2] / l]
        const side = mirrored ? -1 : 1
        const u: V3 = [(v[1] * dir[2] - v[2] * dir[1]) * side, (v[2] * dir[0] - v[0] * dir[2]) * side, (v[0] * dir[1] - v[1] * dir[0]) * side]
        const a = (s.stampRotation * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a)
        const top = sign * stampHeight({ radius: r, intensity: strength })
        for (let i = 0; i < g.count; i++) {
          const o = g.vertices[i] * 3
          const e: V3 = [p[o] - c[0], p[o + 1] - c[1], p[o + 2] - c[2]]
          const x = (e[0] * u[0] + e[1] * u[1] + e[2] * u[2]) / r, y = (e[0] * v[0] + e[1] * v[1] + e[2] * v[2]) / r
          // the stamp has its own outline, so the brush falloff is not used
          const keep = 1 - mask[g.vertices[i]]
          const h = top * keep * sampleStamp(s.stamp, x * ca + y * sa, y * ca - x * sa)
          for (let k = 0; k < 3; k++) p[o + k] += (s.direction === 'vertex' ? nn[o + k] : dir[k]) * h
        }
        break
      }
    }
    this.finish(g)
  }

  /**
   * Grab: the area is chosen once, when the stroke starts. Positions are always
   * computed from there, so the result only depends on where the pointer is now.
   */
  private grab(s: BrushSettings, r: number, strength: number, copies: { c: V3; n: V3; delta: V3 }[]) {
    const p = this.mesh.positions
    if (!this.anchors.length) {
      // all symmetric areas are picked before anything moves
      for (const { c, n } of copies) this.anchors.push(this.query(c, r, n, s, true))
      this.anchorPos = this.anchors.map((g) => {
        const a = new Float32Array(g.count * 3)
        for (let i = 0; i < g.count; i++) a.set(p.subarray(g.vertices[i] * 3, g.vertices[i] * 3 + 3), i * 3)
        return a
      })
    }
    this.anchors.forEach((g, j) => {
      for (let i = 0; i < g.count; i++) {
        this.save(g.vertices[i])
        p.set(this.anchorPos[j].subarray(i * 3, i * 3 + 3), g.vertices[i] * 3)
      }
    })
    const amount = Math.min(1, strength * 2)
    this.anchors.forEach((g, j) => {
      const d = copies[j].delta
      for (let i = 0; i < g.count; i++) {
        const o = g.vertices[i] * 3, w = g.weights[i] * amount
        for (let k = 0; k < 3; k++) p[o + k] += d[k] * w
      }
    })
    for (const g of this.anchors) this.finish(g)
  }

  private finish(g: Region) {
    if (!g.count) return
    if (g.nodes.size) this.mesh.bvh.refit(g.nodes)
    this.updateNormals(g.vertices, g.count)
  }

  /** Recompute normals of the given vertices and their neighbours. */
  updateNormals(vertices: Uint32Array, count: number) {
    const { positions: p, normals: nn, index, adjacency: { start, list } } = this.mesh
    const pass = ++this.pass
    for (let i = 0; i < count; i++) {
      const v = vertices[i]
      for (let k = start[v]; k < start[v + 1]; k++) {
        const f = list[k]
        if (this.seenFace[f] === pass) continue
        this.seenFace[f] = pass
        for (let c = 0; c < 3; c++) {
          const u = index[f * 3 + c]
          if (this.seen[u] === pass) continue
          this.seen[u] = pass
          let x = 0, y = 0, z = 0
          for (let j = start[u]; j < start[u + 1]; j++) {
            const q = list[j] * 3
            const a = index[q] * 3, b = index[q + 1] * 3, d = index[q + 2] * 3
            const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
            const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]
            x += uy * vz - uz * vy; y += uz * vx - ux * vz; z += ux * vy - uy * vx
          }
          const l = Math.hypot(x, y, z) || 1
          nn[u * 3] = x / l; nn[u * 3 + 1] = y / l; nn[u * 3 + 2] = z / l
          this.mesh.markDirty(u)
        }
      }
    }
  }

  /** Put recorded values back (undo) or forward (redo). */
  restore(r: StrokeRecord, to: 'before' | 'after') {
    const src = r[to], size = r.kind === 'shape' ? 3 : 1, dst = this.store(r.kind)
    for (let i = 0; i < r.vertices.length; i++) {
      for (let k = 0; k < size; k++) dst[r.vertices[i] * size + k] = src[i * size + k]
      if (r.kind !== 'shape') this.mesh.markDirty(r.vertices[i])
    }
    if (r.kind === 'shape') {
      this.updateNormals(r.vertices, r.vertices.length)
      this.mesh.bvh.refit()
      this.mesh.updateBounds()
    }
    this.mesh.upload(r.kind)
  }
}

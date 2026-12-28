import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { MeshData } from '../src/core/meshData'
import { computeNormals, measure } from '../src/core/topology'
import { BRUSHES, DEFAULT_BRUSH, stampHeight, type BrushId, type BrushSettings } from '../src/sculpt/brushes'
import { SculptKernel, type SymmetryAxes } from '../src/sculpt/kernel'
import { plane, sphere } from './helpers'

const NONE: SymmetryAxes = [false, false, false]

function stroke(mesh: MeshData, brush: BrushId, over: Partial<BrushSettings> = {}, o: {
  at?: Vector3; normal?: Vector3; invert?: boolean; symmetry?: SymmetryAxes; dabs?: number; delta?: Vector3; kernel?: SculptKernel
} = {}) {
  const k = o.kernel ?? new SculptKernel(mesh)
  const center = o.at ?? new Vector3(0, 0, 5)
  const normal = o.normal ?? center.clone().normalize()
  k.begin(brush)
  for (let i = 0; i < (o.dabs ?? 3); i++) {
    k.dab(brush, { ...DEFAULT_BRUSH, radius: 1.5, ...over }, {
      center, normal, view: normal, up: new Vector3(0, 1, 0), delta: o.delta, pressure: 1, invert: !!o.invert,
    }, o.symmetry ?? NONE)
  }
  return { kernel: k, record: k.end() }
}

const radii = (m: MeshData) => Array.from({ length: m.vertexCount }, (_, v) => Math.hypot(...m.positions.subarray(v * 3, v * 3 + 3)))
const heights = (m: MeshData) => Array.from({ length: m.vertexCount }, (_, v) => m.positions[v * 3 + 2])

describe('sculpt kernel', () => {
  it('every brush changes geometry only inside its radius, and undo is exact', () => {
    for (const brush of BRUSHES) {
      const m = sphere()
      // a rough surface, so that smoothing and flattening brushes have something to do
      for (let i = 0; i < m.positions.length; i++) m.positions[i] += Math.sin(i * 12.9898) * 0.02
      m.normals.set(computeNormals(m.positions, m.index))
      m.bvh.refit()
      const before = m.positions.slice()
      const { kernel, record } = stroke(m, brush, {}, { delta: new Vector3(0.4, 0, 0) })
      expect(record, brush).not.toBeNull()
      const c = new Vector3(0, 0, 5), p = new Vector3()
      let changed = 0
      for (let v = 0; v < m.vertexCount; v++) {
        const moved = [0, 1, 2].some((k) => m.positions[v * 3 + k] !== before[v * 3 + k]) || m.mask[v] > 0
        if (!moved) continue
        changed++
        // later dabs may reach vertices that an earlier dab pulled in
        expect(p.fromArray(before, v * 3).distanceTo(c), brush).toBeLessThan(1.5 + 0.6)
      }
      expect(changed, brush).toBeGreaterThan(20)
      const after = m.positions.slice()
      kernel.restore(record!, 'before')
      expect(m.positions, brush).toEqual(before)
      expect(Math.max(...m.mask), brush).toBe(0)
      kernel.restore(record!, 'after')
      expect(m.positions, brush).toEqual(after)
    }
  })

  it('keeps normals and the BVH correct after local updates', () => {
    const m = sphere()
    stroke(m, 'draw', { intensity: 1 }, { dabs: 8 })
    const full = computeNormals(m.positions, m.index)
    let worst = 0
    for (let i = 0; i < full.length; i++) worst = Math.max(worst, Math.abs(full[i] - m.normals[i]))
    expect(worst).toBeLessThan(1e-5)
    const fresh = MeshData.fromArrays(m.positions.slice(), m.index.slice())
    expect(m.bvh.getBoundingBox(new (m.geometry.boundingBox!.constructor as any)()).max.z)
      .toBeCloseTo(fresh.geometry.boundingBox!.max.z, 6)
  })

  it('draw adds material, invert removes it, deflate mirrors inflate', () => {
    const v0 = measure(sphere().positions, sphere().index).volume
    const vol = (b: BrushId, invert = false) => { const m = sphere(); stroke(m, b, {}, { invert }); return measure(m.positions, m.index).volume - v0 }
    expect(vol('draw')).toBeGreaterThan(0.01)
    expect(vol('draw', true)).toBeLessThan(-0.01)
    expect(vol('clay')).toBeGreaterThan(0.01)
    expect(vol('inflate')).toBeGreaterThan(0.01)
    expect(vol('deflate')).toBeCloseTo(vol('inflate', true), 6)
    expect(vol('crease')).toBeLessThan(0)
  })

  it('smooth reduces roughness; polish does so while keeping the volume better', () => {
    const rough = () => {
      const m = sphere(5, 30)
      for (let v = 0; v < m.vertexCount; v++) {
        const s = 1 + Math.sin(v * 78.233) * 0.004
        for (let k = 0; k < 3; k++) m.positions[v * 3 + k] *= s
      }
      m.bvh.refit()
      return m
    }
    const spread = (m: MeshData) => {
      const r = radii(m).filter((_, v) => m.positions[v * 3 + 2] > 4.9)
      const mean = r.reduce((a, b) => a + b) / r.length
      return { sd: Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length), mean }
    }
    const a = spread(rough())
    const s = rough(); stroke(s, 'smooth', { radius: 3 }, { dabs: 6 })
    const p = rough(); stroke(p, 'polish', { radius: 3, intensity: 1 }, { dabs: 6 })
    expect(spread(s).sd).toBeLessThan(a.sd * 0.4)
    expect(spread(p).sd).toBeLessThan(a.sd * 0.5)
    expect(Math.abs(spread(p).mean - a.mean)).toBeLessThan(Math.abs(spread(s).mean - a.mean))
  })

  it('trim cuts to a plane and leaves lower areas alone; scrape and flatten level bumps', () => {
    const bumpy = () => {
      const m = plane()
      for (let v = 0; v < m.vertexCount; v++) m.positions[v * 3 + 2] = 0.2 * Math.cos(m.positions[v * 3] * 3)
      m.normals.set(computeNormals(m.positions, m.index)); m.bvh.refit()
      return m
    }
    const o = { at: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), dabs: 20 }
    const inner = (m: MeshData) => heights(m).filter((_, v) => Math.hypot(m.positions[v * 3], m.positions[v * 3 + 1]) < 1.5)
    const flat = { radius: 4, falloff: 'flat' as const, intensity: 1 }
    const t = bumpy(); stroke(t, 'trim', flat, o)
    expect(Math.max(...inner(t))).toBeLessThan(0.06)
    expect(Math.min(...inner(t))).toBeCloseTo(-0.2, 2)
    const f = bumpy(); stroke(f, 'flatten', flat, o)
    expect(Math.max(...inner(f)) - Math.min(...inner(f))).toBeLessThan(0.02)
    const s = bumpy(); stroke(s, 'scrape', flat, o)
    expect(Math.max(...inner(s))).toBeLessThan(0)
    const raise = bumpy(); stroke(raise, 'trim', flat, { ...o, invert: true })
    expect(Math.min(...inner(raise))).toBeGreaterThan(-0.06)
  })

  it('stamps to the stated height in mm', () => {
    const m = plane()
    const b = { radius: 2, intensity: 0.4 }
    stroke(m, 'stamp', { ...b, stamp: { kind: 'square' } }, { at: new Vector3(), normal: new Vector3(0, 0, 1), dabs: 1 })
    expect(Math.max(...heights(m))).toBeCloseTo(stampHeight(b), 5)
    const raised = heights(m).filter((h) => h > stampHeight(b) / 2).length * 0.01 // 0.1 mm grid
    expect(raised).toBeGreaterThan(5)
    expect(raised).toBeLessThan(8)
  })

  it('mirrors strokes across the symmetry planes', () => {
    const m = sphere()
    stroke(m, 'draw', {}, { at: new Vector3(3, 0, 4), symmetry: [true, false, false] })
    const top = (sx: number) => Math.max(...radii(m).filter((_, v) => m.positions[v * 3] * sx > 1))
    expect(top(1)).toBeGreaterThan(5.05)
    expect(top(-1)).toBeCloseTo(top(1), 4)
  })

  it('grabs exactly by the drag distance, also where mirrored areas overlap', () => {
    const m = plane()
    const c = m.positions.findIndex((_, i) => i % 3 === 0 && Math.hypot(m.positions[i], m.positions[i + 1]) < 1e-4) / 3
    const o = { at: new Vector3(), normal: new Vector3(0, 0, 1), delta: new Vector3(0, 0, 0.7), dabs: 5 }
    stroke(m, 'grab', { intensity: 0.5 }, o)
    expect(m.positions[c * 3 + 2]).toBeCloseTo(0.7, 5)
    const s = plane()
    stroke(s, 'grab', { intensity: 0.5 }, { ...o, symmetry: [true, false, false] })
    expect(s.positions[c * 3 + 2]).toBeCloseTo(1.4, 5)
  })

  it('does not touch masked areas or the back of a thin wall', () => {
    const m = sphere()
    const { kernel } = stroke(m, 'mask', { radius: 2, hardness: 0.9, intensity: 1 }, { dabs: 6 })
    const before = m.positions.slice()
    expect(stroke(m, 'draw', { radius: 1 }, { kernel }).record).toBeNull()
    expect(m.positions).toEqual(before)

    // two parallel walls 0.8 mm apart, joined into one mesh
    const a = plane(6, 60), n = a.vertexCount
    const p = new Float32Array(n * 6), idx = new Uint32Array(a.index.length * 2)
    p.set(a.positions); p.set(a.positions, n * 3)
    for (let v = 0; v < n; v++) p[(n + v) * 3 + 2] = -0.8
    idx.set(a.index)
    for (let i = 0; i < a.index.length; i += 3) idx.set([a.index[i] + n, a.index[i + 2] + n, a.index[i + 1] + n], a.index.length + i)
    const wall = MeshData.fromArrays(p, idx)
    stroke(wall, 'draw', { radius: 2 }, { at: new Vector3(), normal: new Vector3(0, 0, 1) })
    expect(Math.max(...heights(wall))).toBeGreaterThan(0.1)
    expect(Math.min(...heights(wall))).toBeCloseTo(-0.8, 6)
    expect(Math.max(...heights(wall).filter((h) => h < -0.4))).toBeCloseTo(-0.8, 6)
  })

  it('stays fast on a large mesh', () => {
    const m = sphere(30, 220) // 980 k triangles
    expect(m.triangleCount).toBeGreaterThan(900_000)
    const k = new SculptKernel(m)
    k.begin('draw')
    const n = 60, t = performance.now()
    for (let i = 0; i < n; i++) {
      const c = new Vector3(i * 0.05, 0, 30).setLength(30)
      k.dab('draw', { ...DEFAULT_BRUSH, radius: 2 }, { center: c, normal: c.clone().normalize(), view: c, up: new Vector3(0, 1, 0), pressure: 1, invert: false }, NONE)
    }
    const ms = (performance.now() - t) / n
    console.log(`dab: ${ms.toFixed(2)} ms`)
    expect(ms).toBeLessThan(16)
  }, 30_000) // building the test mesh alone can take seconds on a busy machine
})

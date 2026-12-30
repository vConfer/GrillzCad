import { describe, expect, it } from 'vitest'
import { BLUE, clearanceCode, fitTint, GREEN, gripCode, liftRow, RED, summarize, vertexArea, YELLOW, type FitResult } from '../src/core/fit'
import { INNER } from '../src/core/regions'
import { capTriangles, filled, planeOf, sectionArea, sliceMesh, snapToOutline } from '../src/core/section'
import { get } from '../src/core/store'
import { MeshData } from '../src/core/meshData'
import { sphere } from './helpers'

const still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** Two spheres in one mesh, the inner one turned inside out: a hollow ball. */
function hollow(outer: number, inner: number) {
  const a = sphere(outer, 60), b = sphere(inner, 60), n = a.vertexCount
  const index = [...a.index]
  for (let i = 0; i < b.index.length; i += 3) index.push(b.index[i] + n, b.index[i + 2] + n, b.index[i + 1] + n)
  return MeshData.fromArrays(new Float32Array([...a.positions, ...b.positions]), new Uint32Array(index))
}

describe('cross-section', () => {
  it('has the right size and place for a hollow ball, at any angle', () => {
    const m = hollow(5, 4), moved = still.slice()
    moved[12] = 10
    for (const angle of [0, 37, 90]) {
      const plane = planeOf({ kind: 'upright', angle, at: [10, 0, 0] })
      const lines = sliceMesh(m, moved, plane)
      expect(lines).toHaveLength(2)
      expect(lines.every((l) => l.closed)).toBe(true)
      expect(sectionArea(lines)).toBeCloseTo(Math.PI * 9, 0)
      const radii = lines.flatMap((l) => l.points.map((p) => Math.hypot(...p)))
      expect(Math.max(...radii)).toBeCloseTo(5, 1)
      expect(Math.min(...radii)).toBeCloseTo(4, 1)
    }
    const off = sliceMesh(m, moved, planeOf({ kind: 'flat', angle: 0, at: [0, 4.5, 0] }))
    expect(off).toHaveLength(1)
    expect(sectionArea(off)).toBeCloseTo(Math.PI * (25 - 4.5 ** 2), 0)
    expect(sliceMesh(m, moved, planeOf({ kind: 'flat', angle: 0, at: [0, 6, 0] }))).toHaveLength(0)
  })

  it('fills the metal and leaves the hole open', () => {
    const plane = planeOf({ kind: 'flat', angle: 0, at: [0, 0.01, 0] }), lines = sliceMesh(hollow(5, 4), still, plane)
    expect(filled(lines)).toHaveLength(1)
    expect(filled(lines)[0].holes).toHaveLength(1)
    const t = capTriangles(lines, plane)
    let area = 0
    for (let i = 0; i < t.length; i += 9) area += Math.abs((t[i + 3] - t[i]) * (t[i + 8] - t[i + 2]) - (t[i + 5] - t[i + 2]) * (t[i + 6] - t[i])) / 2
    expect(area).toBeCloseTo(sectionArea(lines), 3)
  })

  it('leaves the outline of an open surface open', () => {
    const s = sphere(5, 60), index: number[] = []
    for (let i = 0; i < s.index.length; i += 3) if ([0, 1, 2].every((k) => s.positions[s.index[i + k] * 3 + 1] > 0.5)) index.push(...s.index.slice(i, i + 3))
    const lines = sliceMesh(MeshData.fromArrays(s.positions.slice(), new Uint32Array(index)), still, planeOf({ kind: 'upright', angle: 0, at: [0, 0, 0] }))
    expect(lines).toHaveLength(1)
    expect(lines[0].closed).toBe(false)
    expect(sectionArea(lines)).toBe(0)
  })

  it('snaps to the outline', () => {
    const lines = [{ points: [[0, 0], [10, 0], [10, 10]] as [number, number][], closed: false }]
    expect(snapToOutline(4, 0.3, lines, 0.5)).toEqual([4, 0])
    expect(snapToOutline(4, 0.8, lines, 0.5)).toBeNull()
    expect(snapToOutline(5.1, 5, lines, 0.5)).toBeNull() // the gap between the ends is not an outline
  })
})

describe('fit maps', () => {
  const m = sphere(5, 20), n = m.vertexCount
  m.labels.fill(INNER, 0, n / 2)
  const b = { id: 'x', mesh: m, shape: 0, matrix: '' }
  const depth = new Uint8Array(n * 3)
  depth[n + 1] = 40 // 0.2 mm at the second lift
  const r: FitResult = { grill: b, scan: b, direction: [0, 1, 0], unit: 0.005, lifts: new Float32Array([0, 0.5, 1]), depth,
    clearance: new Float32Array(n).fill(0.05), wall: new Float32Array(n).fill(0.8), area: vertexArea(m), edge: new Uint8Array(n) }
  const f = { ...get().fit, low: 0.03, high: 0.15, wall: 0.5, grip: 0.12 }

  it('uses the colours of the specification', () => {
    expect([-0.05, 0.01, 0.1, 0.3].map((d) => clearanceCode(d, f))).toEqual([RED, YELLOW, GREEN, BLUE])
    expect([0, 0.1, 0.2].map((d) => gripCode(d, f.grip))).toEqual([GREEN, YELLOW, RED])
  })
  it('colours the inside, and the outside only where it collides', () => {
    r.clearance[0] = -0.1; r.clearance[n - 1] = -0.1
    const t = fitTint(r, { ...f, show: 'clearance' })!
    expect([t[0], t[1], t[n - 2], t[n - 1]]).toEqual([RED, GREEN, 0, RED])
  })
  it('sums up areas, overlap and grip', () => {
    r.wall[n - 3] = 0.3
    const s = summarize(r, f)
    expect(s.share.reduce((a, x) => a + x)).toBeCloseTo(1, 5)
    expect(s.overlap).toBeCloseTo(0.1, 5)
    expect(s.wallMin).toBeCloseTo(0.3, 5)
    expect(s.thinArea).toBeCloseTo(r.area[n - 3], 5)
    expect([s.grip, s.gripAt, s.clear]).toEqual([expect.closeTo(0.2, 5), 0.5, 1])
    expect(vertexArea(m).reduce((a, x) => a + x)).toBeCloseTo(4 * Math.PI * 25, -1)
    expect(liftRow(r.lifts, 0.7)).toBe(1)
  })
  it('switches between labels and a map without losing either', () => {
    m.showMap(new Uint8Array(n).fill(GREEN))
    expect((m.geometry.getAttribute('gcLabel').array as Uint8Array)[0]).toBe(GREEN)
    m.showMap(null)
    expect(m.geometry.getAttribute('gcLabel').array).toBe(m.labels)
  })
})

import { BufferGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { areaAt, chartSvg, isInside, lift, lineOfStones, locate, sizesOf, type ChartArea, type StoneChart } from '../src/core/chart'
import { MeshData } from '../src/core/meshData'
import type { Stone, V3 } from '../src/core/gems'

/** A tooth front as part of a cylinder with radius 6 around the y axis, 8 mm wide along the curve and 9 mm high. */
const R = 6, STEP = 0.1
function area(key: number, turn: number): ChartArea {
  const nu = 81, nv = 91, p = new Float32Array(nu * nv * 3), n = new Float32Array(nu * nv * 3), m = new Uint8Array(nu * nv)
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = (-4 + i * STEP) / R + turn, k = i * nv + j
    n.set([Math.sin(a), 0, Math.cos(a)], k * 3)
    p.set([R * Math.sin(a), -4.5 + j * STEP, R * Math.cos(a)], k * 3)
    m[k] = i > 1 && j > 1 && i < nu - 2 && j < nv - 2 ? 1 : 0
  }
  return { key, name: String(key), lo: [-4, -4.5], step: STEP, nu, nv, p, n, m, outline: [[[-3.8, -4.3], [3.8, -4.3], [3.8, 4.3], [-3.8, 4.3]]], at: [turn * 10, 0], min: [-3.8, -4.3], max: [3.8, 4.3] }
}
const areas = [area(1, -0.8), area(2, 0.8)]
const stone = (p: V3, d = 1.3): Stone => ({ id: String(p), p, n: [0, 0, 1], d, tilt: [0, 0], lift: 0 })

describe('stone chart', () => {
  it('goes from the sheet to the metal and back', () => {
    for (const [a, u, v] of [[areas[0], 0, 0], [areas[0], 2.345, -3.21], [areas[1], -3.07, 4.02], [areas[1], 0.512, 1.777]] as const) {
      const { p, n } = lift(a, u, v), at = locate(areas, stone(p.toArray()))!
      expect(Math.hypot(p.x, p.z)).toBeCloseTo(R, 3)
      expect(n.length()).toBeCloseTo(1, 6)
      expect(at.area).toBe(a)
      expect(Math.hypot(at.u - u, at.v - v)).toBeLessThan(0.01)
    }
    expect(locate(areas, stone([0, 0, -R]))).toBeNull() // the back of the grill is on no tooth of the chart
  })
  it('knows which tooth is under the pointer', () => {
    expect(areaAt(areas, -8 + 1, 2)).toMatchObject({ area: areas[0], u: 1, v: 2 })
    expect(areaAt(areas, 8, 0)?.area.key).toBe(2)
    expect(areaAt(areas, 0, 0)).toBeNull()
    expect(isInside(areas[0], 5, 0)).toBe(false)
  })
  it('spreads a row evenly on the curved metal', () => {
    // the same cylinder as a mesh
    const v: number[] = [], f: number[] = [], nu = 121, nv = 41
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = -2 + (4 * i) / (nu - 1); v.push(R * Math.sin(a), -6 + (12 * j) / (nv - 1), R * Math.cos(a)) }
    for (let i = 0; i < nu - 1; i++) for (let j = 0; j < nv - 1; j++) { const k = i * nv + j; f.push(k, k + nv, k + 1, k + 1, k + nv, k + nv + 1) }
    const mesh = MeshData.fromArrays(new Float32Array(v), new Uint32Array(f))
    expect(mesh.geometry).toBeInstanceOf(BufferGeometry)
    const row = lineOfStones(mesh, areas[1], [-3, -2], [3, 2], 1)
    expect(row.length).toBe(Math.floor(Math.hypot(6, 4) / (1.15 * 1.01)) + 1)
    const gaps = row.slice(1).map((s, i) => { const a = locate(areas, row[i])!, b = locate(areas, s)!; return Math.hypot(a.u - b.u, a.v - b.v) })
    expect(Math.min(...gaps)).toBeGreaterThan(1.15)
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.03)
    for (const s of row) expect(Math.hypot(s.p[0], s.p[2])).toBeCloseTo(R, 1)
  })
  it('draws the sheet in real size with a list of sizes', () => {
    const at = lift(areas[0], 1, 2).p.toArray(), stones = [stone(at), stone(lift(areas[1], 0, 0).p.toArray(), 0.8), stone([0, 0, -R], 0.8)]
    expect(sizesOf(stones).map((s) => [s.d, s.count])).toEqual([['1.30', 1], ['0.80', 2]])
    const svg = chartSvg({ name: 'Grill <1>', setting: { stones, prongs: [], items: [], done: null } } as any, { areas } as StoneChart)
    const doc = /viewBox="(\S+) (\S+) (\S+) (\S+)"/.exec(svg)!, size = /width="([\d.]+)mm" height="([\d.]+)mm"/.exec(svg)!
    expect([doc[3], doc[4]]).toEqual([size[1], size[2]])
    expect(svg).toContain('<circle cx="-7.000" cy="-2.000" r="0.650"')
    expect(svg).toContain('3 stones, 1 of them on no tooth')
    expect(svg).not.toContain('<1>')
  })
})

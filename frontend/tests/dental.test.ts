import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { curveLength, curvePoints } from '../src/core/dental'
import { directionOf, fromUniversal, INNER, labelSpots, numberTeeth, parseTooth, tiltOf, universal } from '../src/core/regions'
import { BRUSHES, DEFAULT_BRUSH } from '../src/sculpt/brushes'
import { SculptKernel } from '../src/sculpt/kernel'
import { sphere } from './helpers'

describe('locked fitting surface', () => {
  it('no brush moves a locked vertex, and the rest still moves', () => {
    const at = new Vector3(0, 0, 5), n = new Vector3(0, 0, 1)
    for (const b of BRUSHES.filter((x) => x !== 'mask')) {
      const m = sphere(5, 30)
      for (let v = 0; v < m.vertexCount; v++) if (m.positions[v * 3] > 0) m.labels[v] = INNER
      const before = m.positions.slice(), k = new SculptKernel(m)
      k.guard = INNER
      k.begin(b)
      for (let i = 0; i < 3; i++) {
        k.dab(b, { ...DEFAULT_BRUSH, radius: 2, intensity: 1 }, { center: at, normal: n, view: n, up: new Vector3(0, 1, 0), delta: new Vector3(0.2, 0.1, 0.3), pressure: 1, invert: false }, [false, false, false])
      }
      k.end()
      let moved = 0
      for (let v = 0; v < m.vertexCount; v++) {
        const d = Math.hypot(...[0, 1, 2].map((c) => m.positions[v * 3 + c] - before[v * 3 + c]))
        if (m.labels[v] === INNER) expect(d, `${b} moved the fitting surface`).toBe(0)
        else moved = Math.max(moved, d)
      }
      expect(moved, `${b} moved nothing`).toBeGreaterThan(0)
    }
  })
})

describe('tooth labels', () => {
  it('painting is limited to the brush, undoes exactly, and leaves the shape alone', () => {
    const m = sphere(5, 30), before = m.positions.slice(), k = new SculptKernel(m)
    k.begin('label')
    k.paintLabel(new Vector3(0, 0, 5), new Vector3(0, 0, 1), 1.5, 7)
    const r = k.end()!
    for (let v = 0; v < m.vertexCount; v++) {
      const near = Math.hypot(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2] - 5) < 1.5
      expect(m.labels[v]).toBe(near ? 7 : 0)
    }
    expect(m.positions).toEqual(before)
    m.markDirty(0); m.upload('label')
    expect(labelSpots(m)[0].center[2]).toBeGreaterThan(4.8)
    k.restore(r, 'before')
    expect(m.hasLabels).toBe(false)
    expect(labelSpots(m)).toHaveLength(0)
  })

  it('numbers an arch from the midline, mirrored between upper and lower', () => {
    const arch = Array.from({ length: 14 }, (_, i) => { // 7 teeth per side
      const a = ((i - 6.5) / 6.5) * 1.3
      return { label: i + 1, x: 27 * Math.sin(a), z: 40 * Math.cos(a) }
    })
    const lower = numberTeeth(arch, 'lower').map((t) => t.fdi)
    expect(lower).toEqual([47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37])
    expect(numberTeeth(arch, 'upper').map((t) => t.fdi)).toEqual([27, 26, 25, 24, 23, 22, 21, 11, 12, 13, 14, 15, 16, 17])
    // a tooth missing at the back does not move the midline
    expect(numberTeeth(arch.slice(1), 'lower').find((t) => t.label === 8)!.fdi).toBe(31)
  })

  it('converts FDI and Universal numbers', () => {
    expect([18, 11, 21, 28, 38, 31, 41, 48].map(universal)).toEqual([1, 8, 9, 16, 17, 24, 25, 32])
    for (let n = 1; n <= 32; n++) expect(universal(fromUniversal(n))).toBe(n)
    expect(parseTooth('19', 'fdi')).toBe(0)
    expect(parseTooth('9', 'universal')).toBe(21)
    expect(parseTooth('abc', 'fdi')).toBe(0)
  })

  it('direction and tilt are inverse', () => {
    const t = tiltOf(directionOf(28, -7))
    expect(t.front).toBeCloseTo(28)
    expect(t.side).toBeCloseTo(-7)
  })
})

describe('surface curve', () => {
  it('stays on the surface, passes through its points, and has the right length', () => {
    const m = sphere(5, 60), a = Math.PI / 4
    const points = Array.from({ length: 10 }, (_, i): [number, number, number] => {
      const t = (i / 10) * 2 * Math.PI
      return [5 * Math.sin(a) * Math.cos(t), 5 * Math.cos(a), 5 * Math.sin(a) * Math.sin(t)]
    })
    const p = curvePoints(m, { object: 'x', points, closed: true })
    for (let i = 0; i < p.length; i += 3) expect(Math.abs(Math.hypot(p[i], p[i + 1], p[i + 2]) - 5)).toBeLessThan(0.01)
    for (const q of points) {
      let best = Infinity
      for (let i = 0; i < p.length; i += 3) best = Math.min(best, Math.hypot(p[i] - q[0], p[i + 1] - q[1], p[i + 2] - q[2]))
      expect(best).toBeLessThan(0.02)
    }
    expect(curveLength(p, true)).toBeCloseTo(2 * Math.PI * 5 * Math.sin(a), 0)
  })
})

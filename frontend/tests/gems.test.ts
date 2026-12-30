import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BEADS, DEFAULT_SEAT, EMPTY, gapTo, GEMS, gemGeometry, girdleDepth, girdleOf, mapSetting, newStone, paintStones, placeBeads, prongGeometry, resnap, seatDepth, styled,
  type Stone,
} from '../src/core/gems'
import { sphere } from './helpers'

const gem = GEMS.ideal.gem, seat = DEFAULT_SEAT
let n = 0
const id = () => `s${n++}`
const paint = (radius: number, d = 1.3, stones: Stone[] = []) => {
  const m = sphere(), at = new Vector3(0, 0, 5)
  return { m, stones: paintStones(m, stones, at, at.clone().normalize(), radius, d, gem, seat, id) }
}

describe('stones', () => {
  it('painted stones lie on the surface and keep the metal between them', () => {
    const { stones } = paint(3)
    expect(stones.length).toBeGreaterThan(8)
    for (const s of stones) {
      expect(Math.hypot(...s.p)).toBeCloseTo(5, 1)
      expect(new Vector3(...s.n).dot(new Vector3(...s.p).normalize())).toBeGreaterThan(0.99)
      expect(gapTo(s, stones, gem, seat)).toBeGreaterThan(seat.metal - 0.0045)
    }
  })
  it('painting over a filled spot adds nothing that overlaps', () => {
    const { m, stones } = paint(3), at = new Vector3(0, 0, 5)
    const more = paintStones(m, stones, at, at.clone().normalize(), 3, 1.3, gem, seat, id)
    for (const s of more) expect(gapTo(s, more, gem, seat)).toBeGreaterThan(seat.metal - 0.0045)
  })
  it('the table of a flush stone is level with the surface', () => {
    const s = newStone('a', { p: new Vector3(0, 0, 5), n: new Vector3(0, 0, 1), bend: 0, inner: false }, 1.3)
    const flush = { ...seat, rise: 0 }, table = girdleOf(s, gem, flush).z + 1.3 * (gem.crown + gem.girdle / 2)
    expect(table).toBeCloseTo(5, 6)
    expect(girdleDepth(1.3, gem, { ...flush, rise: 0.1 })).toBeCloseTo(girdleDepth(1.3, gem, flush) - 0.1, 6)
    expect(seatDepth(1.3, gem, { ...flush, under: 0.5 })).toBeCloseTo(seatDepth(1.3, gem, { ...flush, under: 0.3 }) + 0.2, 6)
  })
  it('the drawn stone has the size and height of the profile', () => {
    const g = gemGeometry(gem)
    g.computeBoundingBox()
    const s = g.boundingBox!.getSize(new Vector3()).toArray().sort((a, b) => a - b)
    expect(s[0]).toBeCloseTo(gem.crown + gem.girdle + gem.pavilion, 3)
    expect(s[2]).toBeCloseTo(1, 1)
  })
  it('beads touch the metal and shared ones are fewer', () => {
    const { m, stones } = paint(3), beads = { ...DEFAULT_BEADS, count: 4 }
    const own = placeBeads(m, stones, seat, { ...beads, style: 'own' }, id), shared = placeBeads(m, stones, seat, { ...beads, style: 'shared' }, id)
    expect(shared.length).toBeGreaterThan(stones.length / 2)
    expect(own.length).toBeGreaterThan(shared.length)
    for (const p of [...own, ...shared]) { expect(Math.hypot(...p.p)).toBeCloseTo(5, 1); expect(p.auto).toBe(true) }
    expect(placeBeads(m, stones, seat, { ...beads, style: 'none' }, id)).toHaveLength(0)
  })
  it('stones in a grid get a bead in all four corners', () => {
    const m = sphere(60), pitch = 1.45, stones: Stone[] = []
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const p = new Vector3(i * pitch, j * pitch, 60).setLength(60)
      stones.push(newStone(id(), { p, n: p.clone().normalize(), bend: 0, inner: false }, 1.3))
    }
    const all = placeBeads(m, stones, seat, { ...DEFAULT_BEADS, style: 'shared' }, id), r = 0.675 + DEFAULT_BEADS.d / 2
    const middle = all.map((p) => new Vector3(...p.p)).filter((p) => p.distanceTo(new Vector3(0, 0, 60)) < r + 0.05)
    expect(middle).toHaveLength(4)
    for (const p of middle) expect(Math.abs(Math.abs(p.x) - Math.abs(p.y))).toBeLessThan(0.05)
    for (const p of all) for (const s of stones) expect(new Vector3(...p.p).distanceTo(new Vector3(...s.p))).toBeGreaterThan(0.75)
  })
  it('a layout follows its object and snaps back to the surface', () => {
    const { m, stones } = paint(2), st = { ...EMPTY, stones }
    const moved = mapSetting(st, new Matrix4().makeTranslation(1, 2, 3))!
    expect(moved.stones[0].p[1]).toBeCloseTo(stones[0].p[1] + 2, 6)
    const off = { ...st, stones: stones.map((s) => ({ ...s, p: s.p.map((x) => x * 1.05) as Stone['p'] })) }
    for (const s of resnap(off, m).stones) expect(Math.hypot(...s.p)).toBeCloseTo(5, 1)
  })
  it('every setting style gives a usable seat, and prongs have their height', () => {
    for (const k of ['flush', 'pave', 'bead', 'prong'] as const) {
      const x = styled(k, seat, DEFAULT_BEADS)
      expect(x.seat.style).toBe(k)
      expect(seatDepth(1.3, gem, x.seat)).toBeGreaterThan(0.2)
    }
    const g = prongGeometry(0.8, 0.6, DEFAULT_BEADS)
    g.computeBoundingBox()
    expect(g.boundingBox!.max.toArray().some((v) => Math.abs(v - 0.6) < 0.02)).toBe(true)
  })
})

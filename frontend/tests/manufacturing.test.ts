import { BoxGeometry, CylinderGeometry } from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { beforeEach, expect, test } from 'vitest'
import { make, type MeshObject } from '../src/core/actions'
import { ALLOYS, castingSheet, DEFAULT_CASTING, errorPercent, grams, GRAMS_PER_DWT, stoneWeight, weightOf } from '../src/core/casting'
import { GEMS } from '../src/core/gems'
import { finishOf } from '../src/core/materials'
import { MeshData } from '../src/core/meshData'
import { creased, photoFinish, STUDIOS, studioPixels } from '../src/core/photo'
import { set } from '../src/core/store'
import { surfacePath } from '../src/core/surfacePath'
import { facets, MAX_FACETS } from '../src/viewport/gemMaterial'
import { plane, sphere } from './helpers'

const solid = (g: BoxGeometry | CylinderGeometry) => {
  g.deleteAttribute('normal'); g.deleteAttribute('uv')
  const m = mergeVertices(g, 1e-5)
  return MeshData.fromArrays(new Float32Array(m.getAttribute('position').array), new Uint32Array(m.index!.array))
}
const object = (name: string, mesh: MeshData, extra = {}) => make({ name, mesh, ...extra }) as MeshObject
beforeEach(() => set({ casting: DEFAULT_CASTING, gemstone: 'moissanite', gem: GEMS.ideal.gem, objects: [], castResult: null }))

test('weight comes from the closed volume and the density', () => {
  const cube = object('Cube', solid(new BoxGeometry(10, 10, 10)))
  expect(weightOf([cube], 10.36).grams).toBeCloseTo(10.36, 4)
  expect(weightOf([cube], 13.07).grams / GRAMS_PER_DWT).toBeCloseTo(8.404, 2)
  const w = weightOf([cube, object('Sheet', plane(10, 4))], 10)
  expect(w.grams).toBeCloseTo(10, 4)
  expect(w.open.map((o) => o.name)).toEqual(['Sheet'])
  expect(w.overlap).toBe(false)
  expect(weightOf([cube, object('Other', solid(new BoxGeometry(4, 4, 4)))], 10).overlap).toBe(true)
  // metals in the usual order: the more gold, the heavier
  const d = (id: string) => ALLOYS.find((a) => a.id === id)!.density
  expect(d('y10') < d('y14') && d('y14') < d('y18') && d('sterling') < d('fine')).toBe(true)
})

test('shrinkage from a test piece', () => {
  expect(errorPercent(20, 19.64)).toBeCloseTo(1.8, 6)
  expect(errorPercent(20, 20.1)).toBeCloseTo(-0.5, 6)
  expect(grams(1000, 13.07)).toBeCloseTo(13.07)
})

test('carats of round stones match the trade tables', () => {
  const stones = (d: number) => object('x', sphere(3, 4), { setting: { stones: [{ id: 'a', p: [0, 0, 3], n: [0, 0, 1], d, tilt: [0, 0], lift: 0 }], prongs: [], items: [], done: null } })
  // a 6.5 mm diamond weighs about 1 ct, a 1.3 mm one about 0.009 ct
  set({ gemstone: 'diamond' })
  expect(stoneWeight(stones(6.5))!.carats).toBeGreaterThan(0.93)
  expect(stoneWeight(stones(6.5))!.carats).toBeLessThan(1.07)
  expect(stoneWeight(stones(1.3))!.carats).toBeCloseTo(0.0085, 2)
})

test('the casting sheet says what is in the file and is safe to open', () => {
  const o = object('<b>Grill</b>', solid(new BoxGeometry(10, 10, 10)), { pattern: { from: 'x', name: 'Grill', cast: 1.8, print: [0.2, 0.2, 0.3], polish: 0.05, volume: 950 } })
  const s = castingSheet(o, null)
  expect(s).not.toContain('<b>Grill')
  expect(s).toContain('1.8 % casting shrinkage')
  expect(s).toContain(`${(0.95 * 13.07).toFixed(2)} g`) // the finished piece, not the pattern
})

test('distance along a sphere, a cylinder and round a corner', () => {
  const ball = sphere(5, 40), a = surfacePath(ball, [0, 0, 5], [5, 0, 0])!
  expect(a.length).toBeCloseTo((5 * Math.PI) / 2, 1)
  expect(a.points.every((p) => Math.abs(Math.hypot(...p) - 5) < 0.02)).toBe(true)
  // a helix: 90 degrees round and 6 up
  const tube = solid(new CylinderGeometry(4, 4, 20, 128, 60)), h = surfacePath(tube, [0, -3, 4], [4, 3, 0])!
  expect(h.length).toBeCloseTo(Math.hypot(2 * Math.PI, 6), 1)
  const box = solid(new BoxGeometry(10, 10, 10, 20, 20, 20)), c = surfacePath(box, [2, 0, 5], [5, 0, 1])!
  expect(c.length).toBeGreaterThan(6.97)
  expect(c.length).toBeLessThan(7.05) // 3 to the edge and 4 beyond it
})
test('the way goes round a thin wall and never through it', () => {
  const w = surfacePath(solid(new BoxGeometry(10, 10, 0.4, 25, 25, 1)), [0, 2, 0.2], [0, 2, -0.2])!
  expect(w.length).toBeGreaterThan(6.34)
  expect(w.length).toBeLessThan(6.6)
})
test('no way between separate pieces', () => {
  const a = solid(new BoxGeometry(2, 2, 2)), n = a.vertexCount, p = new Float32Array(n * 6)
  p.set(a.positions); p.set(a.positions.map((x, i) => (i % 3 ? x : x + 10)), n * 3)
  const two = MeshData.fromArrays(p, new Uint32Array([...a.index, ...[...a.index].map((i) => i + n)]))
  expect(surfacePath(two, [0, 0, 1], [10, 0, 1])).toBeNull()
})

test('sharp edges stay sharp in pictures and round metal smooth', () => {
  const box = creased(solid(new BoxGeometry(2, 2, 2)))
  for (let i = 0; i < box.normal.length; i += 3) expect(Math.max(...[0, 1, 2].map((k) => Math.abs(box.normal[i + k])))).toBeCloseTo(1, 5)
  const ball = creased(sphere(5, 20))
  for (let i = 0; i < ball.normal.length; i += 3) expect(ball.normal[i] * ball.position[i] + ball.normal[i + 1] * ball.position[i + 1] + ball.normal[i + 2] * ball.position[i + 2]).toBeGreaterThan(4.98)
})
test('polished in pictures unless the piece has its own finish', () => {
  expect(photoFinish({ material: 'yellow', finish: null }).roughness).toBeLessThan(finishOf({ material: 'yellow' }).roughness)
  expect(photoFinish({ material: 'yellow', finish: { color: '#fff', roughness: 0.4, metalness: 1, reflect: 1 } }).roughness).toBe(0.4)
  expect(photoFinish({ material: 'stone', finish: null }).roughness).toBe(0.8)
})
test('a brilliant has its facets, all with the stone behind them', () => {
  for (const { gem } of Object.values(GEMS)) {
    const f = facets(gem)
    expect(f.length).toBeGreaterThan(56)
    expect(f.length).toBeLessThanOrEqual(MAX_FACETS)
    expect(f.every((p) => p.w > 0)).toBe(true)
  }
})
test('the lamps of a studio stand where they should', () => {
  for (const id of Object.keys(STUDIOS) as (keyof typeof STUDIOS)[]) expect(studioPixels(id, 128, 64).every((x) => x >= 0 && x < 60)).toBe(true)
  // the tall lamp at the left (yaw -68), seen in the way three.js looks directions up
  const w = 512, h = 256, p = studioPixels('studio', w, h), yaw = (-68 * Math.PI) / 180, at = (dx: number, dz: number) => p[(Math.floor((112 / 180) * h) * w + Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + 0.5) * w)) * 4]
  expect(at(Math.sin(yaw), Math.cos(yaw))).toBeGreaterThan(5)
  expect(at(-Math.sin(yaw + 0.5), Math.cos(yaw + 0.5))).toBeLessThan(5)
})

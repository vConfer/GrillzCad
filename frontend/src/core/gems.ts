/** Stones, prongs and lettering as editable data, and the geometry that depends on it. Mirrors backend/geometry/gems.py. */
import { BufferAttribute, BufferGeometry, LatheGeometry, Matrix4, Vector2, Vector3 } from 'three'
import type { MeshData } from './meshData'
import { INNER } from './regions'

export type V3 = [number, number, number]
export interface Stone {
  id: string
  /** point on the metal and the direction straight out of it, object coordinates */
  p: V3; n: V3
  d: number
  /** degrees from the surface normal: up/down and left/right */
  tilt: [number, number]
  /** mm that this stone stands higher than the seat setting says */
  lift: number
}
export interface Prong { id: string; p: V3; n: V3; d: number; h: number; /** made for the stones, and made again when they change */ auto: boolean }
export interface LetterMove { dx: number; dy: number; turn: number; scale: number }
export interface TextItem {
  id: string; kind: 'text' | 'logo'; name: string; text: string; font: string; contours: number[][] | null
  size: number; spacing: number; height: number; raised: boolean; angle: number; even: number
  p: V3; n: V3; up: V3; letters: Record<string, LetterMove>
}
export interface CheckReport {
  stones: number; through: number; thin: number; close: number; overlap: number; through_inner: number; left_min: number | null
  between_min: number | null; wall_typical: number | null; wall_needed?: number; missing: number
}
export interface BuildReport {
  volume_before: number; volume: number; pieces: number; pieces_before: number; crumbs: number; stones: number; prongs: number; letters: number
  watertight: boolean; check?: CheckReport
}
export interface Setting {
  stones: Stone[]; prongs: Prong[]; items: TextItem[]
  /** set on the finished metal: where its editable layout is, and how it was made */
  done: { from: string; report: BuildReport; gem: Gem; seat: Seat; beads: Beads } | null
}
export const EMPTY: Setting = { stones: [], prongs: [], items: [], done: null }

/** Shares of the diameter. */
export interface Gem { table: number; crown: number; girdle: number; pavilion: number }
export const GEMS: Record<string, { label: string; gem: Gem }> = {
  ideal: { label: 'Round brilliant', gem: { table: 0.57, crown: 0.155, girdle: 0.03, pavilion: 0.43 } },
  shallow: { label: 'Shallow round', gem: { table: 0.62, crown: 0.12, girdle: 0.03, pavilion: 0.4 } },
  deep: { label: 'Deep round', gem: { table: 0.56, crown: 0.17, girdle: 0.04, pavilion: 0.45 } },
}
export type Style = 'flush' | 'pave' | 'bead' | 'prong'
export interface Seat {
  style: Style; rise: number; extra: number; allowance: number; bearing: number; clearance: number; under: number; hole: number; metal: number; floor: number
}
export interface Beads { style: 'none' | 'shared' | 'own'; count: number; d: number; h: number; shape: 'round' | 'taper'; taper: number; root: number; auto: boolean }

const SEAT: Seat = { style: 'flush', rise: 0, extra: 0.05, allowance: 0, bearing: 0.15, clearance: 0.05, under: 0.05, hole: 0, metal: 0.1, floor: 0.3 }
const BEADS: Beads = { style: 'shared', count: 4, d: 0.35, h: 0.1, shape: 'round', taper: 0.6, root: 0.3, auto: true }
/** Starting points for the four ways of setting. Everything can be changed afterwards. */
export const STYLES: Record<Style, { label: string; hint: string; seat: Partial<Seat>; beads: Partial<Beads> }> = {
  flush: { label: 'Flush', hint: 'The table is level with the metal; tiny shared beads hold the stones.', seat: { rise: 0, metal: 0.1 }, beads: { style: 'shared', d: 0.35, h: 0.1, shape: 'round' } },
  pave: { label: 'Pavé', hint: 'Stones stand a little higher, held by shared beads.', seat: { rise: 0.06, metal: 0.12 }, beads: { style: 'shared', d: 0.42, h: 0.22, shape: 'round' } },
  bead: { label: 'Bead', hint: 'Every stone has its own beads around it.', seat: { rise: 0.03, metal: 0.4 }, beads: { style: 'own', count: 4, d: 0.4, h: 0.2, shape: 'round' } },
  prong: { label: 'Prong', hint: 'The girdle sits at the metal and taller prongs reach over the stone.', seat: { rise: 0.22, metal: 0.55 }, beads: { style: 'own', count: 4, d: 0.5, h: 0.4, shape: 'taper' } },
}
export const styled = (style: Style, seat: Seat, beads: Beads): { seat: Seat; beads: Beads } =>
  ({ seat: { ...seat, ...STYLES[style].seat, style }, beads: { ...beads, ...STYLES[style].beads } })
export const DEFAULT_SEAT = SEAT, DEFAULT_BEADS = BEADS

export const girdleDepth = (d: number, gem: Gem, seat: Seat) => d * (gem.crown + gem.girdle / 2) - seat.rise
export const seatRadius = (d: number, seat: Seat) => (d + seat.extra) / 2 + seat.allowance
/** Depth of the whole cut below the metal surface. */
export function seatDepth(d: number, gem: Gem, seat: Seat) {
  const slope = gem.pavilion / 0.5
  return girdleDepth(d, gem, seat) + (gem.girdle * d) / 2 + seat.allowance * Math.hypot(1, slope) + gem.pavilion * d + Math.max(seat.clearance * Math.hypot(1, slope), seat.under)
}

const v3 = (a: V3) => new Vector3(...a)
const UP = new Vector3(0, 1, 0)
/** Right and up on the surface, seen from outside. */
export function tangents(n: Vector3): [Vector3, Vector3] {
  const right = new Vector3().crossVectors(Math.abs(n.y) < 0.95 ? UP : new Vector3(0, 0, -1), n).normalize()
  return [right, new Vector3().crossVectors(n, right)]
}
export function axisOf(s: Stone): Vector3 {
  const n = v3(s.n).normalize()
  if (!s.tilt[0] && !s.tilt[1]) return n
  const [right, up] = tangents(n), r = Math.PI / 180
  return n.applyAxisAngle(right, -s.tilt[0] * r).applyAxisAngle(up, s.tilt[1] * r).normalize()
}
export const girdleOf = (s: Stone, gem: Gem, seat: Seat) => v3(s.p).addScaledVector(axisOf(s), s.lift - girdleDepth(s.d, gem, seat))

/** Rows of 8 numbers for the backend. */
export const stoneRows = (stones: Stone[]) => new Float32Array(stones.flatMap((s) => [...s.p, ...axisOf(s).toArray(), s.d, s.lift]))
export const prongRows = (prongs: Prong[]) => new Float32Array(prongs.flatMap((s) => [...s.p, ...s.n, s.d, s.h]))

// ---- on the surface -----------------------------------------------------------------------------
const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
export interface Footing { p: Vector3; n: Vector3; /** largest angle in degrees between the normal and the metal around it */ bend: number; inner: boolean }
function normalAt(mesh: MeshData, face: number, at: Vector3, out: Vector3) {
  const [a, b, c] = [0, 1, 2].map((k) => mesh.index[face * 3 + k])
  const A = new Vector3().fromArray(mesh.positions, a * 3), B = new Vector3().fromArray(mesh.positions, b * 3), C = new Vector3().fromArray(mesh.positions, c * 3)
  const ab = B.clone().sub(A), ac = C.clone().sub(A), flat = new Vector3().crossVectors(ab, ac), area = flat.lengthSq() || 1
  const q = at.clone().sub(A), wb = new Vector3().crossVectors(q, ac).dot(flat) / area, wc = new Vector3().crossVectors(ab, q).dot(flat) / area
  const v = new Vector3()
  out.set(0, 0, 0).addScaledVector(v.fromArray(mesh.normals, a * 3), 1 - wb - wc).addScaledVector(v.fromArray(mesh.normals, b * 3), wb).addScaledVector(v.fromArray(mesh.normals, c * 3), wc)
  // at hard edges the averaged vertex normals say nothing about this triangle
  if (out.normalize().dot(flat.normalize()) < 0.9) out.copy(flat)
  return [a, b, c].filter((x) => mesh.labels[x] === INNER).length > 1
}
/** Closest place on the metal, with the direction of the metal averaged over a disc of radius r. */
export function footing(mesh: MeshData, at: Vector3, r: number, hint?: Vector3): Footing {
  mesh.bvh.closestPointToPoint(at, hit)
  const p = hit.point.clone(), n = new Vector3(), inner = normalAt(mesh, hit.faceIndex, p, n)
  const [x, y] = tangents(hint && hint.dot(n) > 0.3 ? hint.clone().normalize() : n), around: Vector3[] = []
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4, q = p.clone().addScaledVector(x, Math.cos(a) * r * 0.75).addScaledVector(y, Math.sin(a) * r * 0.75), m = new Vector3()
    mesh.bvh.closestPointToPoint(q, hit)
    normalAt(mesh, hit.faceIndex, hit.point, m)
    if (hit.distance > r * 0.6) m.negate() // hangs over an edge
    around.push(m)
  }
  const mean = n.clone()
  for (const m of around) if (m.dot(n) > 0) mean.add(m)
  mean.normalize()
  const bend = (Math.acos(Math.max(-1, Math.min(1, ...around.map((m) => m.dot(mean))))) * 180) / Math.PI
  return { p, n: mean, bend, inner }
}
export const newStone = (id: string, f: Footing, d: number): Stone => ({ id, p: f.p.toArray(), n: f.n.toArray(), d, tilt: [0, 0], lift: 0 })

/** Smallest metal between a stone's seat and the others; negative when they overlap. */
export function gapTo(s: Stone, others: Stone[], gem: Gem, seat: Seat) {
  const g = girdleOf(s, gem, seat), r = seatRadius(s.d, seat)
  let gap = Infinity
  for (const o of others) {
    if (o.id === s.id || Math.abs(o.p[0] - s.p[0]) > o.d + s.d + 1) continue
    gap = Math.min(gap, girdleOf(o, gem, seat).distanceTo(g) - r - seatRadius(o.d, seat))
  }
  return gap
}

/** Stones that a brush of this radius adds: as many as fit, each against its neighbours. */
export function paintStones(mesh: MeshData, stones: Stone[], at: Vector3, n: Vector3, radius: number, d: number, gem: Gem, seat: Seat, id: () => string): Stone[] {
  const all = [...stones], added: Stone[] = [], pitch = 2 * seatRadius(d, seat) + seat.metal
  const fits = (q: Vector3) => {
    if (q.distanceTo(at) > radius + 1e-3) return false
    const f = footing(mesh, q, d / 2, n)
    if (f.inner || f.bend > 38 || f.n.dot(n) < 0.2 || f.p.distanceTo(at) > radius + 0.02) return false
    const s = newStone(id(), f, d)
    if (gapTo(s, all, gem, seat) < seat.metal - 0.004) return false
    all.push(s)
    added.push(s)
    return true
  }
  // Seats lie below the surface, so on a round surface the stones have to stand a little further apart.
  const WIDER = [1.004, 1.03, 1.06, 1.1]
  const clear = (q: Vector3, near: Stone[]) => near.every((s) => v3(s.p).distanceTo(q) > 0.97 * (seatRadius(s.d, seat) + seatRadius(d, seat) + seat.metal))
  for (let guard = 0; guard < 300; guard++) {
    // the spots that touch two stones at once make the rows
    const near = all.filter((s) => v3(s.p).distanceTo(at) < radius + 1.6 * pitch)
    const paired = WIDER.some((wide) => {
      const spots: [number, Vector3][] = []
      for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
        const a = v3(near[i].p), b = v3(near[j].p), l = a.distanceTo(b)
        const ra = wide * (seatRadius(near[i].d, seat) + seatRadius(d, seat) + seat.metal), rb = wide * (seatRadius(near[j].d, seat) + seatRadius(d, seat) + seat.metal)
        if (l < 1e-6 || l > 0.999 * (ra + rb) || l > 1.45 * pitch) continue
        const x = (l * l + ra * ra - rb * rb) / (2 * l), h = Math.sqrt(Math.max(0, ra * ra - x * x))
        const dir = b.clone().sub(a).divideScalar(l), side = new Vector3().crossVectors(v3(near[i].n), dir).normalize()
        for (const k of [1, -1]) {
          const q = a.clone().addScaledVector(dir, x).addScaledVector(side, k * h)
          if (q.distanceTo(at) <= radius && clear(q, near)) spots.push([q.distanceTo(at), q])
        }
      }
      return spots.sort((a, b) => a[0] - b[0]).some(([, q]) => fits(q))
    })
    if (paired) continue
    if (clear(at, near) && fits(at)) continue
    // beside a single stone: towards the brush first, then level with it, so that one dab fills the whole brush
    const beside = near.some((s) => {
      const p = v3(s.p), [x, y] = tangents(v3(s.n)), to = at.clone().sub(p), r = seatRadius(s.d, seat) + seatRadius(d, seat) + seat.metal
      const ways = [0, 180, 60, 120, 240, 300].map((a) => x.clone().multiplyScalar(Math.cos(a * Math.PI / 180)).addScaledVector(y, Math.sin(a * Math.PI / 180)))
      if (to.length() > 0.05) ways.unshift(to.normalize())
      return ways.some((w) => WIDER.some((wide) => { const q = p.clone().addScaledVector(w, r * wide); return clear(q, near) && fits(q) }))
    })
    if (!beside) break
  }
  return added
}

// ---- prongs and beads -----------------------------------------------------------------------------
/**
 * Beads for the stones: shared ones where three stones meet, a bead for each stone where the corner between
 * four is too wide for one, and more where a stone has too few.
 */
export function placeBeads(mesh: MeshData, stones: Stone[], seat: Seat, b: Beads, id: () => string): Prong[] {
  if (b.style === 'none' || !stones.length) return []
  const at = stones.map((s) => v3(s.p)), r = stones.map((s) => seatRadius(s.d, seat)), out: Prong[] = [], pts: Vector3[] = []
  const reach = 0.06 // how far a bead comes over the edge of the seat
  const biggest = Math.max(...r), order = stones.map((_, i) => i).sort((i, j) => at[i].x - at[j].x)
  const near: number[][] = stones.map(() => [])
  for (let a = 0; a < order.length; a++) for (let c = a + 1; c < order.length; c++) {
    const i = order[a], j = order[c]
    if (at[j].x - at[i].x > 2 * biggest + b.d + 1) break
    if (at[i].distanceTo(at[j]) < r[i] + r[j] + b.d + 0.6) { near[i].push(j); near[j].push(i) }
  }
  const held = stones.map(() => [] as Vector3[])
  const add = (q: Vector3, n: Vector3, d: number) => {
    out.push({ id: id(), p: q.toArray(), n: n.toArray(), d, h: b.h, auto: true })
    pts.push(q)
  }
  const crowded = (q: Vector3, d: number) => pts.some((p) => p.distanceTo(q) < 0.95 * d)
  const square = new Set<number>() // stones of a grid, which want a bead in all four corners
  if (b.style === 'shared') {
    for (let i = 0; i < stones.length; i++) for (const j of near[i]) for (const k of near[j]) {
      if (!(i < j && j < k) || !near[i].includes(k)) continue
      // the point with the same distance to all three seats
      const q = at[i].clone().add(at[j]).add(at[k]).divideScalar(3)
      for (let t = 0; t < 12; t++) {
        const e = [i, j, k].map((x) => q.distanceTo(at[x]) - r[x]), mean = (e[0] + e[1] + e[2]) / 3
        ;[i, j, k].forEach((x, m) => q.addScaledVector(at[x].clone().sub(q).normalize(), 0.6 * (e[m] - mean)))
      }
      const room = Math.min(...[i, j, k].map((x) => q.distanceTo(at[x]) - r[x])), d = Math.max(b.d, 2 * (room + reach))
      if (d > 1.5 * b.d && room < 0.32 * (r[i] + r[j] + r[k]) && !stones.some((_, x) => q.distanceTo(at[x]) < r[x])) {
        for (const x of [i, j, k]) {
          const p = at[x].clone().addScaledVector(q.clone().sub(at[x]).normalize(), r[x] + b.d / 2 - reach), f = footing(mesh, p, b.d / 2)
          if (f.inner || f.bend > 50 || crowded(f.p, 0.8 * b.d)) continue // the four of a corner may touch
          square.add(x)
          add(f.p, f.n, b.d)
          held[x].push(f.p)
        }
        continue
      }
      if (d > 1.5 * b.d || room < -0.02 || stones.some((_, x) => x !== i && x !== j && x !== k && q.distanceTo(at[x]) < r[x])) continue
      const f = footing(mesh, q, d / 2)
      if (f.inner || f.bend > 50 || crowded(f.p, d)) continue
      add(f.p, f.n, d)
      for (const x of [i, j, k]) held[x].push(f.p)
    }
  }
  for (let i = 0; i < stones.length; i++) {
    const want = b.style === 'own' ? b.count : near[i].length && !square.has(i) ? 3 : 4, n = axisOf(stones[i]), [x, y] = tangents(n)
    const angle = (q: Vector3) => { const d = q.clone().sub(at[i]); return Math.atan2(d.dot(y), d.dot(x)) }
    const free: { a: number; f: Footing }[] = []
    for (let k = 0; k < 48; k++) {
      const a = (k * Math.PI) / 24, dir = x.clone().multiplyScalar(Math.cos(a)).addScaledVector(y, Math.sin(a))
      const q = at[i].clone().addScaledVector(dir, r[i] + b.d / 2 - reach)
      if (near[i].some((j) => q.distanceTo(at[j]) < r[j] + b.d * 0.3)) continue
      const f = footing(mesh, q, b.d / 2, n)
      // the whole foot has to stand on metal, so that nothing sticks out past the rim
      if (f.inner || f.bend > 35 || f.n.dot(n) < 0.75 || f.p.distanceTo(q) > 0.35 * b.d + 0.12 * stones[i].d) continue
      free.push({ a, f })
    }
    const taken = held[i].map(angle), apart = (a: number, c: number) => Math.abs(((a - c + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
    if (!taken.length && b.style === 'own') { // the turn that lets the most beads stand evenly
      let best: typeof free = []
      for (let t = 0; t < 48 / want; t++) {
        const set = Array.from({ length: want }, (_, k) => free.find((o) => apart(o.a, (t * Math.PI) / 24 + (k * 2 * Math.PI) / want) < 0.07)).filter((o): o is (typeof free)[0] => !!o && !crowded(o.f.p, b.d))
        const diagonal = want === 4 && Math.abs(t - 6) < Math.abs((best as any).turn - 6)
        if (set.length > best.length || (set.length === best.length && diagonal)) { best = set; (best as any).turn = t }
      }
      for (const o of best) { add(o.f.p, o.f.n, b.d); taken.push(o.a) }
    }
    while (taken.length < want) {
      const pick = free.filter((o) => !crowded(o.f.p, b.d)).map((o) => [taken.length ? Math.min(...taken.map((t) => apart(t, o.a))) : Math.PI, o] as const).sort((a, c) => c[0] - a[0])[0]
      if (!pick || pick[0] < 0.9) break
      add(pick[1].f.p, pick[1].f.n, b.d)
      taken.push(pick[1].a)
    }
  }
  return out
}

/** Put stones and hand-placed prongs back onto a surface that has changed. */
export function resnap(s: Setting, mesh: MeshData, moved?: Matrix4): Setting {
  const m = moved ?? new Matrix4()
  const land = (p: V3, n: V3, r: number) => {
    const f = footing(mesh, v3(p).applyMatrix4(m), r, v3(n).transformDirection(m))
    return { p: f.p.toArray() as V3, n: f.n.toArray() as V3 }
  }
  return { ...s, stones: s.stones.map((x) => ({ ...x, ...land(x.p, x.n, x.d / 2) })), prongs: s.prongs.map((x) => ({ ...x, ...land(x.p, x.n, x.d / 2) })),
    items: s.items.map((x) => ({ ...x, ...land(x.p, x.n, Math.min(1, x.size / 3)), up: v3(x.up).transformDirection(m).toArray() })) }
}
/** Follow a change of the object's own coordinates, such as scaling. Stones keep their size. */
export function mapSetting(s: Setting | null, m: Matrix4): Setting | null {
  if (!s) return null
  const inv = new Matrix4().copy(m).invert().transpose()
  const at = <T extends { p: V3; n: V3 }>(x: T): T => ({ ...x, p: v3(x.p).applyMatrix4(m).toArray(), n: v3(x.n).transformDirection(inv).toArray() })
  return { ...s, stones: s.stones.map(at), prongs: s.prongs.map(at), items: s.items.map((x) => ({ ...at(x), up: v3(x.up).transformDirection(m).toArray() })) }
}

// ---- shapes for the view ------------------------------------------------------------------------------
/** Round brilliant with a diameter of 1: 57 facets, girdle at the origin, table towards +Z. */
export function gemGeometry(gem: Gem, arc = 3): BufferGeometry {
  const r = 0.5, rt = gem.table / 2, zt = gem.crown + gem.girdle / 2, g = gem.girdle / 2, p = gem.pavilion, c = Math.cos(Math.PI / 8)
  const rs = rt < 0.7 * r ? Math.min(0.78 * r, (r + rt) / 2 / c) : (r + rt) / 2, zs = g + (zt - g) * Math.min(1, Math.max(0, (r - rs * c) / Math.max(r - rt, 1e-9)))
  const rl = 0.22 * r, zl = -g - p * (1 - (rl * c) / r), n = 16 * arc, tri: number[] = []
  const at = (rad: number, z: number, t: number): V3 => [rad * Math.cos(t), rad * Math.sin(t), z], a = (k: number) => (Math.PI / 4) * k
  const T = (k: number) => at(rt, zt, a(k)), S = (k: number) => at(rs, zs, a(k + 0.5)), L = (k: number) => at(rl, zl, a(k + 0.5))
  const G = (j: number) => at(r, g, (j * 2 * Math.PI) / n), H = (j: number) => at(r, -g, (j * 2 * Math.PI) / n)
  const f = (...q: V3[]) => { for (const x of q) tri.push(...x) }
  for (let k = 0; k < 8; k++) {
    const j0 = 2 * arc * k
    f([0, 0, zt], T(k), T(k + 1)); f(T(k), S(k), T(k + 1)); f(T(k), S(k - 1), G(j0)); f(T(k), G(j0), S(k))
    f([0, 0, -g - p], L(k), H(j0)); f([0, 0, -g - p], H(j0), L(k - 1))
    for (let j = 0; j < 2 * arc; j++) { f(S(k), G(j0 + j), G(j0 + j + 1)); f(L(k), H(j0 + j + 1), H(j0 + j)) }
  }
  for (let j = 0; j < n; j++) { f(G(j), H(j), H(j + 1)); f(G(j), H(j + 1), G(j + 1)) }
  const out = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(tri), 3))
  out.computeVertexNormals()
  return out
}
/** (r, z) of a prong from its root to its top; z = 0 is the metal surface. */
export function prongOutline(d: number, h: number, b: Pick<Beads, 'shape' | 'taper' | 'root'>, steps = 8): [number, number][] {
  const r = d / 2, top = r * (b.shape === 'taper' ? b.taper : 1), cap = h > 0 ? Math.min(top, h) : 0
  const dome = Array.from({ length: steps + 1 }, (_, i): [number, number] => { const t = (i * Math.PI) / 2 / steps; return [i === steps ? 0 : top * Math.cos(t), h - cap + cap * Math.sin(t)] })
  return [[0, -b.root], [r, -b.root], [r, 0], ...dome.filter((q) => q[1] > 1e-6)]
}
export function prongGeometry(d: number, h: number, b: Beads): BufferGeometry {
  return new LatheGeometry(prongOutline(d, h, b).map(([r, z]) => new Vector2(r, z)), 20).rotateX(Math.PI / 2)
}
/** Matrix that moves a local solid to p with +Z along n. */
export function poseAt(p: Vector3, n: Vector3, scale = 1) {
  const [x, y] = tangents(n)
  return new Matrix4().makeBasis(x, y, n).scale(new Vector3(scale, scale, scale)).setPosition(p)
}

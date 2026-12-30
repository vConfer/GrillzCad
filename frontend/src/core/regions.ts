/** Teeth on a scan and the inner surface of a grill: labels per vertex plus what they mean. */
import type { MeshData } from './meshData'

export type Arch = 'upper' | 'lower'
export type Numbering = 'fdi' | 'universal'
/** fdi is 0 while the number is unknown */
export interface Tooth { label: number; fdi: number }
export interface ShellReport {
  volume_mm3: number; clearance_min?: number; clearance_typical?: number; wall_min?: number; wall_typical?: number
  grip: number; pieces: number; bridges: number; teeth: number; watertight: boolean
}
export type Regions =
  | { kind: 'teeth'; arch: Arch; teeth: Tooth[]; /** made from a shell of another program, see ownShell.ts */ guide?: boolean }
  | { kind: 'shell'; locked: boolean; report: ShellReport | null; source: string; settings: ShellSettings | null; direction: number[]; /** tooth labels it was built over */ covered?: number[]; /** the teeth of a shell made elsewhere: the object, and where it lies in the shell's own coordinates */ guide?: { id: string; to: number[] } }

export const INNER = 1
export const MAX_LABEL = 250

export interface ShellSettings {
  thickness: number; clearance: number; gum_margin: number; front: number; back: number; edge_open: number; side_margin: number
  connected: boolean; connector: number; edge_style: 'round' | 'chamfer' | 'square'; edge_size: number; polish: number; groove: number; groove_width: number
  border: boolean; border_width: number; border_height: number; undercut: number; pitch: number
  auto_direction: boolean; tilt_front: number; tilt_side: number
}
export const DEFAULT_SHELL: ShellSettings = {
  thickness: 0.8, clearance: 0.05, gum_margin: 0.4, front: 1, back: 1, edge_open: 0, side_margin: 0, connected: true, connector: 1,
  edge_style: 'round', edge_size: 0.35, polish: 0.3, groove: 0.3, groove_width: 0.4, border: false, border_width: 0.5, border_height: 0.2, undercut: 0.1, pitch: 0.15,
  auto_direction: true, tilt_front: 0, tilt_side: 0,
}
const rad = Math.PI / 180
/** Unit vector for a direction tilted from straight up, towards the front (+Z) and the side (+X). */
export function directionOf(front: number, side: number): [number, number, number] {
  const v = [Math.tan(side * rad), 1, Math.tan(front * rad)], l = Math.hypot(...v)
  return [v[0] / l, v[1] / l, v[2] / l]
}
export const tiltOf = (d: number[]) => ({ front: Math.atan2(d[2], d[1]) / rad, side: Math.atan2(d[0], d[1]) / rad })

/** FDI 11..48 to the Universal numbers 1..32 used in the United States. */
export function universal(fdi: number) {
  const q = Math.floor(fdi / 10), p = fdi % 10
  return q === 1 ? 9 - p : q === 2 ? 8 + p : q === 3 ? 25 - p : 24 + p
}
export function fromUniversal(n: number) {
  return n <= 8 ? 10 + (9 - n) : n <= 16 ? 20 + (n - 8) : n <= 24 ? 30 + (25 - n) : 40 + (n - 24)
}
export const toothName = (fdi: number, how: Numbering) => (fdi ? String(how === 'fdi' ? fdi : universal(fdi)) : '?')
/** Teeth without a number are called by their place, counted from the left as one looks at the front. */
export const nameOf = (t: Tooth, how: Numbering) => (t.fdi ? toothName(t.fdi, how) : String(t.label))
/** Read a typed number. Returns 0 when it is not a tooth. */
export function parseTooth(text: string, how: Numbering) {
  const n = Number(text)
  if (!Number.isInteger(n)) return 0
  if (how === 'universal') return n >= 1 && n <= 32 ? fromUniversal(n) : 0
  return n >= 11 && n <= 48 && n % 10 >= 1 && n % 10 <= 8 ? n : 0
}

/** Centre and mean normal of every label, in object coordinates. */
export interface Spot { label: number; center: [number, number, number]; normal: [number, number, number]; count: number }
const cache = new WeakMap<MeshData, { version: number; spots: Spot[] }>()
export function labelSpots(m: MeshData): Spot[] {
  const hit = cache.get(m)
  if (hit && hit.version === m.labelVersion) return hit.spots
  const sum = new Float64Array(256 * 7)
  const { positions: p, normals: n, labels } = m
  for (let v = 0; v < labels.length; v++) {
    const l = labels[v]
    if (!l) continue
    const o = l * 7
    for (let k = 0; k < 3; k++) { sum[o + k] += p[v * 3 + k]; sum[o + 3 + k] += n[v * 3 + k] }
    sum[o + 6]++
  }
  const spots: Spot[] = []
  for (let l = 1; l < 256; l++) {
    const c = sum[l * 7 + 6]
    if (!c) continue
    const g = (k: number) => sum[l * 7 + k]
    const len = Math.hypot(g(3), g(4), g(5)) || 1
    spots.push({ label: l, count: c, center: [g(0) / c, g(1) / c, g(2) / c], normal: [g(3) / len, g(4) / len, g(5) / len] })
  }
  cache.set(m, { version: m.labelVersion, spots })
  return spots
}

/**
 * Number the teeth from the midline outwards. Teeth stand with the biting edge up (+Y) and the
 * front towards +Z, so the patient's right is at -X for a lower arch and at +X for an upper one.
 * Missing teeth are not recognised; the numbers can be changed one by one.
 */
export function numberTeeth(centres: { label: number; x: number; z: number }[], arch: Arch): Tooth[] {
  if (!centres.length) return []
  const xs = centres.map((c) => c.x), zs = centres.map((c) => c.z)
  const cx = centres.length > 2 ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0
  const back = Math.min(...zs) - 5
  const sorted = centres.map((c) => ({ ...c, a: Math.atan2(c.x - cx, c.z - back) })).sort((a, b) => a.a - b.a)
  // the midline lies between the two neighbours whose middle is closest to straight ahead
  let split = sorted.filter((c) => c.a < 0).length, best = Infinity
  for (let i = 1; i < sorted.length; i++) {
    const m = Math.abs(sorted[i - 1].a + sorted[i].a) / 2
    if (m < best) { best = m; split = i }
  }
  return sorted.map((c, i) => {
    const left = i < split, position = left ? split - i : i - split + 1
    const quadrant = arch === 'lower' ? (left ? 4 : 3) : (left ? 2 : 1)
    return { label: c.label, fdi: position <= 8 ? quadrant * 10 + position : 0 }
  }).sort((a, b) => a.label - b.label)
}

const HUES = [28, 205, 145, 325, 60, 260, 100, 0, 180, 290]
/** RGB of a tooth label; neighbours get clearly different hues. */
export function labelColor(label: number): [number, number, number] {
  const h = HUES[label % HUES.length] / 60, c = 0.62, x = c * (1 - Math.abs((h % 2) - 1)), m = 0.28
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
  return [r + m, g + m, b + m]
}

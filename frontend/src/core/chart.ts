/**
 * The 2D stone chart: every tooth laid flat, in millimetres. The chart holds no stones of its own. It shows the
 * layout of the metal, and what is done on it goes to the surface point below, so both views always agree.
 */
import { Matrix4, Vector3 } from 'three'
import { runOp } from './api'
import { download, encode, job, newId, type MeshObject } from './actions'
import { curvePoints } from './dental'
import { footing, gapTo, newStone, seatRadius, type Footing, type Stone, type V3 } from './gems'
import { clearOf, editSetting, scanOf, settingOf } from './jewelry'
import type { MeshData } from './meshData'
import { get, set, toast } from './store'
import { toothName } from './regions'

export type V2 = [number, number]
/** One tooth on the sheet. Grids are stored column by column: index = i * nv + j for u number i and v number j. */
export interface ChartArea {
  key: number; name: string; lo: V2; step: number; nu: number; nv: number; p: Float32Array; n: Float32Array; m: Uint8Array
  outline: V2[][]; /** where the area's own origin lies on the sheet */ at: V2; min: V2; max: V2
}
export interface StoneChart { id: string; mesh: MeshData; shape: number; areas: ChartArea[]; spots: V3[] }
export interface Spot { area: ChartArea; u: number; v: number }

const GAP = 1.4
export async function openChart(o: MeshObject, more: V3[] = []) {
  const s = get(), scan = scanOf(o), curve = s.curve?.object === o.id && s.curve.closed ? s.curve : null, st = settingOf(o)
  const area = s.stoneTool.area === 'mask' || (s.stoneTool.area === 'curve' && curve) ? s.stoneTool.area : scan ? 'teeth' : 'spot'
  const e = encode(area === 'teeth' ? [o, scan!] : [o])
  if (area === 'mask') e.arrays.mask0 = o.mesh.mask
  if (area === 'curve') e.arrays.curve = curvePoints(o.mesh, curve!).slice()
  const known = s.chart?.id === o.id ? s.chart.spots : [], spots = [...known, ...more]
  const from = area === 'spot' ? [...spots, ...st.stones.map((x) => x.p), ...st.prongs.map((x) => x.p)] : null
  if (from && !from.length) { set({ chart: { id: o.id, mesh: o.mesh, shape: o.mesh.shapeVersion, areas: [], spots } }); return }
  const mesh = o.mesh, shape = mesh.shapeVersion
  const r = await job('Laying the teeth flat', (c) => runOp<{ areas: { key: number; lo: V2; step: number; size: [number, number]; outline: V2[][] }[] }>('stone_chart',
    { ...e.meta, params: { area, spots: from } }, e.arrays, c), [o])
  if (!r) return
  const m = new Matrix4().fromArray(o.matrix), q = new Vector3()
  const teeth = scan?.regions?.kind === 'teeth' && area === 'teeth' ? scan.regions.teeth : []
  const made = r.meta.areas.map((a, i) => {
    const [nu, nv] = a.size, p = r.arrays[`p${i}`] as Float32Array, inside = r.arrays[`m${i}`] as Uint8Array
    let x = 0, y = 0, v = 0, k = 0
    for (let j = 0; j < inside.length; j += 7) if (inside[j]) { q.fromArray(p, j * 3).applyMatrix4(m); x += q.x; y += q.y; v += a.lo[1] + (j % nv) * a.step; k++ }
    const pts = a.outline.flat(), t = teeth.find((z) => z.label === a.key)
    const min: V2 = [Math.min(...pts.map((z) => z[0])), Math.min(...pts.map((z) => z[1]))], max: V2 = [Math.max(...pts.map((z) => z[0])), Math.max(...pts.map((z) => z[1]))]
    return { x: x / k, area: { key: a.key, name: t ? toothName(t.fdi, s.teeth.numbering) : '', lo: a.lo, step: a.step, nu, nv, p, n: r.arrays[`n${i}`] as Float32Array, m: inside,
      outline: a.outline, at: [0, (y - v) / k] as V2, min, max } }
  }).sort((a, b) => a.x - b.x) // left to right as seen from the front
  let right = 0
  const areas = made.map(({ area: a }, i) => { a.at[0] = right - a.min[0]; right += a.max[0] - a.min[0] + GAP; return a.name ? a : { ...a, name: String(i + 1) } })
  set({ chart: { id: o.id, mesh, shape, areas, spots } })
}
export const isCurrent = (c: StoneChart | null, o: MeshObject | null) => !!c && !!o && c.id === o.id && c.mesh === o.mesh && c.shape === o.mesh.shapeVersion

// ---- between the sheet and the metal ----------------------------------------------------------
/** The surface point and direction under a place on an area. */
export function lift(a: ChartArea, u: number, v: number): { p: Vector3; n: Vector3 } {
  const x = Math.min(a.nu - 1.001, Math.max(0, (u - a.lo[0]) / a.step)), y = Math.min(a.nv - 1.001, Math.max(0, (v - a.lo[1]) / a.step))
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, p = new Vector3(), n = new Vector3(), t = new Vector3()
  for (const [di, dj, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
    const k = ((i + di) * a.nv + j + dj) * 3
    p.addScaledVector(t.fromArray(a.p, k), w)
    n.addScaledVector(t.fromArray(a.n, k), w)
  }
  return { p, n: n.normalize() }
}
export function isInside(a: ChartArea, u: number, v: number) {
  const i = Math.round((u - a.lo[0]) / a.step), j = Math.round((v - a.lo[1]) / a.step)
  return i >= 0 && j >= 0 && i < a.nu && j < a.nv && a.m[i * a.nv + j] > 0
}
const found = new WeakMap<ChartArea[], WeakMap<object, Spot | null>>()
/** Where a point of the metal lies on the chart; null when it is on none of the areas. */
export function locate(areas: ChartArea[], x: { p: V3 }): Spot | null {
  let seen = found.get(areas)
  if (!seen) found.set(areas, (seen = new WeakMap()))
  if (seen.has(x)) return seen.get(x)!
  const [px, py, pz] = x.p
  let best = 0.6 ** 2, hit: { area: ChartArea; i: number; j: number } | null = null
  const near = (a: ChartArea, i: number, j: number) => { const k = (i * a.nv + j) * 3; return (a.p[k] - px) ** 2 + (a.p[k + 1] - py) ** 2 + (a.p[k + 2] - pz) ** 2 }
  for (const a of areas) {
    const jump = Math.max(1, Math.round(0.4 / a.step))
    let d = Infinity, ci = 0, cj = 0
    for (let i = 0; i < a.nu; i += jump) for (let j = 0; j < a.nv; j += jump) { const e = near(a, i, j); if (e < d) { d = e; ci = i; cj = j } }
    if (d > 4) continue
    for (let i = Math.max(0, ci - jump); i <= Math.min(a.nu - 1, ci + jump); i++) for (let j = Math.max(0, cj - jump); j <= Math.min(a.nv - 1, cj + jump); j++) {
      const e = near(a, i, j) + (a.m[i * a.nv + j] ? 0 : 0.01) // on a shared border the tooth that owns the place wins
      if (e < best) { best = e; hit = { area: a, i, j } }
    }
  }
  let out: Spot | null = null
  if (hit) { // between the grid points
    const { area: a } = hit, i = Math.min(a.nu - 2, Math.max(1, hit.i)), j = Math.min(a.nv - 2, Math.max(1, hit.j)), at = (ii: number, jj: number) => new Vector3().fromArray(a.p, (ii * a.nv + jj) * 3)
    const r = new Vector3(px, py, pz).sub(at(i, j)), du = at(i + 1, j).sub(at(i - 1, j)).divideScalar(2), dv = at(i, j + 1).sub(at(i, j - 1)).divideScalar(2)
    const limit = (q: number) => Math.min(1.5, Math.max(-1.5, q))
    out = { area: a, u: a.lo[0] + (i + limit(r.dot(du) / (du.lengthSq() || 1))) * a.step, v: a.lo[1] + (j + limit(r.dot(dv) / (dv.lengthSq() || 1))) * a.step }
  }
  seen.set(x, out)
  return out
}
/** The area under a place on the sheet. */
export function areaAt(areas: ChartArea[], x: number, y: number): Spot | null {
  for (const area of areas) if (isInside(area, x - area.at[0], y - area.at[1])) return { area, u: x - area.at[0], v: y - area.at[1] }
  return null
}
export function footingAt(mesh: MeshData, s: Spot, d: number): Footing {
  const { p, n } = lift(s.area, s.u, s.v)
  return footing(mesh, p, d / 2, n)
}

// ---- editing ------------------------------------------------------------------------------------
/** Stones side by side along a line, as many as fit, spread evenly from end to end. */
export function lineOfStones(mesh: MeshData, a: ChartArea, from: V2, to: V2, d: number): Stone[] {
  const { seat } = get(), l = Math.hypot(to[0] - from[0], to[1] - from[1]), pitch = (2 * seatRadius(d, seat) + seat.metal) * 1.01, n = Math.floor(l / pitch + 1e-6)
  return Array.from({ length: n + 1 }, (_, k): V2 => { const t = n ? k / n : 0.5; return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t] })
    .filter(([u, v]) => isInside(a, u, v)).map(([u, v]) => newStone(newId(), footingAt(mesh, { area: a, u, v }, d), d))
}
export function onArea<T extends { p: V3 }>(chart: StoneChart, list: T[], key: number) { return list.filter((x) => locate(chart.areas, x)?.area.key === key) }

/** Put the layout of one tooth on another one, centre on centre, as it is or as its mirror image. */
export function copyTooth(o: MeshObject, chart: StoneChart, from: number, to: number, mirror: boolean) {
  const a = chart.areas.find((x) => x.key === from), b = chart.areas.find((x) => x.key === to)
  if (!a || !b || a === b) return
  const st = settingOf(o), { gem, seat, stoneTool: t } = get(), old = new Set(onArea(chart, st.stones, to)), rest = st.stones.filter((x) => !old.has(x)), fresh: Stone[] = []
  const middle = (x: ChartArea): V2 => [(x.min[0] + x.max[0]) / 2, (x.min[1] + x.max[1]) / 2], ma = middle(a), mb = middle(b)
  let left = 0
  for (const s of onArea(chart, st.stones, from)) {
    const at = locate(chart.areas, s)!, u = mb[0] + (at.u - ma[0]) * (mirror ? -1 : 1), v = mb[1] + at.v - ma[1], r = seatRadius(s.d, seat) + t.margin * 0.5
    const fits = isInside(b, u, v) && Array.from({ length: 12 }, (_, k) => (k * Math.PI) / 6).every((w) => isInside(b, u + r * Math.cos(w), v + r * Math.sin(w)))
    const x = fits ? { ...newStone(newId(), footingAt(o.mesh, { area: b, u, v }, s.d), s.d), tilt: [s.tilt[0], s.tilt[1] * (mirror ? -1 : 1)] as V2, lift: s.lift } : null
    if (x && gapTo(x, [...rest, ...fresh], gem, seat) >= seat.metal - 0.03) fresh.push(x)
    else left++
  }
  editSetting(o, 'Copy tooth layout', { stones: [...rest, ...fresh] })
  toast('ok', `${fresh.length} stones copied to tooth ${b.name}.${left ? ` ${left} did not fit there; use Fill to close the rest.` : ''}`)
}
export function addLine(o: MeshObject, a: ChartArea, from: V2, to: V2) {
  const fresh = lineOfStones(o.mesh, a, from, to, get().stoneTool.diameter)
  if (!fresh.length) return
  const { freed, stones } = clearOf(settingOf(o).stones, fresh)
  editSetting(o, 'Row of stones', { stones })
  if (freed) toast('info', `${freed} stones in the way of the row were removed.`)
}

// ---- the sheet ----------------------------------------------------------------------------------
/** From the largest to the smallest size. Always shown with the size in words, never by colour alone. */
const RAMP = ['#f4f1ea', '#8ec5ff', '#5fd3b3', '#c7a6ff', '#ffb27a', '#f58bb5', '#d7dc6a', '#9aa7b5']
export function sizesOf(stones: Stone[]) {
  const n = new Map<string, number>()
  for (const s of stones) { const k = s.d.toFixed(2); n.set(k, (n.get(k) ?? 0) + 1) }
  return [...n].sort((a, b) => +b[0] - +a[0]).map(([d, count], i) => ({ d, count, colour: RAMP[Math.min(i, RAMP.length - 1)] }))
}
/** A drawing in real size (1 unit = 1 mm) for the bench: outlines, stones coloured by size, a list of sizes. */
export function chartSvg(o: MeshObject, chart: StoneChart): string {
  const st = settingOf(o), sizes = sizesOf(st.stones), of = new Map(sizes.map((s) => [s.d, s.colour])), f = (x: number) => x.toFixed(3)
  const xs = chart.areas.flatMap((a) => [a.at[0] + a.min[0], a.at[0] + a.max[0]]), ys = chart.areas.flatMap((a) => [a.at[1] + a.min[1], a.at[1] + a.max[1]])
  const x0 = Math.min(...xs) - 3, x1 = Math.max(Math.max(...xs) + 3, x0 + 46), y0 = Math.min(...ys) - 4, y1 = Math.max(...ys) + 3, foot = 5 + sizes.length * 2.6, w = x1 - x0, h = y1 - y0 + foot
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${f(w)}mm" height="${f(h)}mm" viewBox="${f(x0)} ${f(-y1)} ${f(w)} ${f(h)}" font-family="sans-serif">`, `<rect x="${f(x0)}" y="${f(-y1)}" width="${f(w)}" height="${f(h)}" fill="#fff"/>`]
  for (const a of chart.areas) {
    const d = a.outline.map((l) => `M${l.map(([u, v]) => `${f(a.at[0] + u)} ${f(-a.at[1] - v)}`).join('L')}Z`).join('')
    out.push(`<path d="${d}" fill="#f3e3bd" fill-rule="evenodd" stroke="#7a5a1c" stroke-width=".12"/>`, `<text x="${f(a.at[0] + (a.min[0] + a.max[0]) / 2)}" y="${f(-a.at[1] - a.min[1] + 2.2)}" font-size="1.6" text-anchor="middle">${a.name}</text>`)
  }
  let missing = 0
  for (const s of st.stones) {
    const at = locate(chart.areas, s)
    if (!at) { missing++; continue }
    out.push(`<circle cx="${f(at.area.at[0] + at.u)}" cy="${f(-at.area.at[1] - at.v)}" r="${f(s.d / 2)}" fill="${of.get(s.d.toFixed(2))}" stroke="#222" stroke-width=".06"/>`)
  }
  for (const s of st.prongs) { const at = locate(chart.areas, s); if (at) out.push(`<circle cx="${f(at.area.at[0] + at.u)}" cy="${f(-at.area.at[1] - at.v)}" r="${f(s.d / 2)}" fill="#a67c1f"/>`) }
  const name = o.name.replace(/[&<>]/g, '')
  out.push(`<text x="${f(x0 + 2)}" y="${f(-y0 + 1.5)}" font-size="1.7">${name}: ${st.stones.length} stones${missing ? `, ${missing} of them on no tooth of this chart` : ''}. Print at 100 % for real size.</text>`)
  sizes.forEach((s, i) => { const y = -y0 + 4.2 + i * 2.6; out.push(`<circle cx="${f(x0 + 3)}" cy="${f(y)}" r="${f(Math.min(1.1, +s.d / 2))}" fill="${s.colour}" stroke="#222" stroke-width=".06"/><text x="${f(x0 + 5)}" y="${f(y + 0.6)}" font-size="1.7">${s.d} mm: ${s.count}</text>`) })
  return out.join('\n') + '\n</svg>\n'
}
export function saveChart(o: MeshObject, chart: StoneChart) {
  download(`${o.name.replace(/[\\/:*?"<>|]+/g, '_')} stone chart.svg`, new TextEncoder().encode(chartSvg(o, chart)) as Uint8Array<ArrayBuffer>)
}

/** Stamp shapes as height functions on the square [-1, 1]^2, with soft edges so that they mesh well. */

export type StampKind = 'round' | 'ring' | 'square' | 'diamond' | 'star' | 'heart' | 'cross' | 'image'
export interface StampAlpha {
  kind: StampKind
  /** grey-scale picture for kind "image": white = high */
  image?: { name: string; width: number; height: number; data: Float32Array }
}

const SOFT = 0.12
const edge = (d: number) => { const t = Math.min(1, Math.max(0, -d / SOFT)); return t * t * (3 - 2 * t) }

function star(x: number, y: number) {
  // distance to a five-pointed star outline, inner radius 0.45 of the outer one
  const sector = Math.PI / 5
  let a = Math.atan2(x, y)
  a = Math.abs(((a + 11 * sector) % (2 * sector)) - sector)
  a = sector - a
  const r = Math.hypot(x, y)
  const px = r * Math.sin(a), py = r * Math.cos(a)
  const ix = 0.42 * Math.sin(sector), iy = 0.42 * Math.cos(sector)
  const ex = ix, ey = iy - 0.95
  return (px * -ey + (py - 0.95) * ex) / Math.hypot(ex, ey)
}

function heart(x: number, y: number) {
  const px = Math.abs(x) / 0.95, py = (y + 0.75) / 0.95 * 0.72
  if (py + px > 1) return (Math.hypot(px - 0.25, py - 0.75) - Math.SQRT2 / 4) * 0.95
  const m = 0.5 * Math.max(px + py, 0)
  const d = Math.min(px * px + (py - 1) ** 2, (px - m) ** 2 + (py - m) ** 2)
  return Math.sqrt(d) * Math.sign(px - py) * 0.95
}

export function sampleStamp(s: StampAlpha, x: number, y: number): number {
  switch (s.kind) {
    case 'round': return edge(Math.hypot(x, y) - 0.95)
    case 'ring': return edge(Math.abs(Math.hypot(x, y) - 0.72) - 0.22)
    case 'square': return edge(Math.max(Math.abs(x), Math.abs(y)) - 0.68)
    case 'diamond': return edge((Math.abs(x) + Math.abs(y) - 0.95) * Math.SQRT1_2)
    case 'cross': return edge(Math.max(Math.min(Math.abs(x), Math.abs(y)) - 0.26, Math.max(Math.abs(x), Math.abs(y)) - 0.9))
    case 'star': return edge(star(x, y))
    case 'heart': return edge(heart(x, y))
    case 'image': {
      const im = s.image
      if (!im) return 0
      // fit the picture inside the brush circle, keeping its proportions
      const k = 2 / Math.hypot(1, im.height / im.width)
      const u = (x / k + 0.5) * im.width - 0.5
      const v = (0.5 - (y / k) * (im.width / im.height)) * im.height - 0.5
      if (u < -0.5 || v < -0.5 || u > im.width - 0.5 || v > im.height - 0.5) return 0
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0
      const at = (i: number, j: number) =>
        im.data[Math.min(im.height - 1, Math.max(0, j)) * im.width + Math.min(im.width - 1, Math.max(0, i))]
      return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
    }
  }
}

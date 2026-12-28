export type FalloffCurve = 'smooth' | 'dome' | 'linear' | 'sharp' | 'flat'

const CURVES: Record<FalloffCurve, (t: number) => number> = {
  smooth: (t) => { const s = 1 - t * t; return s * s },
  dome: (t) => Math.sqrt(Math.max(0, 1 - t * t)),
  linear: (t) => 1 - t,
  sharp: (t) => (1 - t) * (1 - t) * (1 - t),
  flat: () => 1,
}

/**
 * Brush weight at a relative distance t (0 centre, 1 rim). `hardness` is the share
 * of the radius that gets full strength before the curve starts.
 */
export function falloff(curve: FalloffCurve, hardness: number, t: number): number {
  if (t >= 1) return 0
  if (t <= hardness) return 1
  return CURVES[curve]((t - hardness) / (1 - hardness))
}

/** Settings and light for product pictures. The lights are painted onto a sphere around the piece. */
import type { SceneObject } from './store'
import { finishOf, MATERIALS, type Finish } from './materials'
import type { MeshData } from './meshData'

export type StudioId = 'studio' | 'dark' | 'tent' | 'warm' | 'own'
export interface PhotoSettings {
  studio: StudioId; /** degrees that the surroundings are turned */ turn: number; reflections: number; exposure: number
  key: number; keyYaw: number; keyPitch: number; soft: number
  backdrop: 'plain' | 'fade' | 'none'; color: string; ground: 'none' | 'shadow' | 'mirror'; shadow: number
  size: string; width: number; height: number; type: 'png' | 'jpeg'; scans: boolean; quality: number
}
export const DEFAULT_PHOTO: PhotoSettings = {
  studio: 'studio', turn: 0, reflections: 1, exposure: 1, key: 1.2, keyYaw: -35, keyPitch: 50, soft: 12,
  backdrop: 'fade', color: '#e9e6e1', ground: 'shadow', shadow: 0.55, size: 'square', width: 2000, height: 2000, type: 'png', scans: false, quality: 96,
}
export const SIZES: Record<string, { label: string; width: number; height: number }> = {
  square: { label: 'Square, 2000 × 2000', width: 2000, height: 2000 }, portrait: { label: 'Portrait 4:5, 1600 × 2000', width: 1600, height: 2000 },
  story: { label: 'Story 9:16, 1080 × 1920', width: 1080, height: 1920 }, wide: { label: 'Wide, 1920 × 1080', width: 1920, height: 1080 }, uhd: { label: '4K, 3840 × 2160', width: 3840, height: 2160 },
}
export const sizeOf = (p: PhotoSettings) => SIZES[p.size] ?? { label: 'Own size', width: p.width, height: p.height }
/** Complete looks to start from. */
export const LOOKS: Record<string, { label: string; set: Partial<PhotoSettings> }> = {
  shop: { label: 'Shop white', set: { studio: 'studio', backdrop: 'plain', color: '#ffffff', ground: 'shadow', shadow: 0.4, exposure: 1.05, key: 1.2, reflections: 1 } },
  soft: { label: 'Soft grey', set: { studio: 'studio', backdrop: 'fade', color: '#e9e6e1', ground: 'shadow', shadow: 0.55, exposure: 1, key: 1.2, reflections: 1 } },
  black: { label: 'Black mirror', set: { studio: 'dark', backdrop: 'fade', color: '#17181b', ground: 'mirror', shadow: 0.6, exposure: 1.15, key: 1.6, reflections: 1.2 } },
  warm: { label: 'Warm', set: { studio: 'warm', backdrop: 'fade', color: '#6b4a33', ground: 'shadow', shadow: 0.6, exposure: 1.05, key: 1.4, reflections: 1.1 } },
}

/** In a picture metals are high-polished unless the object has its own finish. */
export const photoFinish = (o: Pick<SceneObject, 'material' | 'finish'>): Finish => o.finish || !MATERIALS[o.material].metalness ? finishOf(o) : { ...finishOf(o), roughness: 0.07 }

/** Lamp: direction and half size in degrees, soft edge, light in linear RGB. Negative light is a black flag. */
type Lamp = [yaw: number, pitch: number, w: number, h: number, edge: number, r: number, g: number, b: number]
interface Room { top: number[]; middle: number[]; floor: number[]; lamps: Lamp[] }
const sparks = (seed: number, n: number, power: number): Lamp[] => Array.from({ length: n }, (_, i) => {
  const a = Math.sin(seed + i * 12.9898) * 43758.5453, b = Math.sin(seed + i * 78.233) * 12543.123, u = a - Math.floor(a), v = b - Math.floor(b)
  return [u * 360 - 180, 8 + v * 72, 2.2, 2.2, 1.2, power, power * 0.97, power * 0.92]
})
export const STUDIOS: Record<Exclude<StudioId, 'own'>, { label: string; room: Room }> = {
  studio: { label: 'Studio softboxes', room: { top: [0.75, 0.75, 0.76], middle: [0.3, 0.3, 0.31], floor: [0.34, 0.33, 0.32], lamps: [
    [0, 78, 60, 16, 6, 5, 5, 5], [-68, 22, 15, 42, 4, 6, 5.9, 5.7], [72, 18, 9, 45, 3, 4.5, 4.6, 4.8], [180, 30, 38, 14, 6, 3, 3, 3], [-26, 8, 5, 60, 3, -0.27, -0.27, -0.27], [36, 5, 7, 60, 3, -0.27, -0.27, -0.27], [5, 32, 8, 5, 3, 3, 3, 3], ...sparks(3, 10, 7)] } },
  dark: { label: 'Dark, small lights', room: { top: [0.08, 0.08, 0.09], middle: [0.03, 0.03, 0.035], floor: [0.05, 0.05, 0.055], lamps: [
    [-60, 25, 8, 46, 3, 8, 7.8, 7.4], [62, 25, 8, 46, 3, 7, 7.2, 7.6], [0, 74, 50, 8, 4, 7, 7, 7], [0, 24, 16, 3, 2, 3, 3, 3], [180, 35, 30, 5, 4, 5, 5, 5], ...sparks(7, 46, 16)] } },
  tent: { label: 'Light tent', room: { top: [1.5, 1.5, 1.5], middle: [1.05, 1.05, 1.05], floor: [0.75, 0.75, 0.75], lamps: [
    [0, 6, 12, 22, 5, -0.85, -0.85, -0.85], [-90, 0, 14, 60, 5, -0.7, -0.7, -0.7], [90, 0, 14, 60, 5, -0.7, -0.7, -0.7], [0, 75, 40, 12, 5, 2, 2, 2], ...sparks(5, 8, 5)] } },
  warm: { label: 'Warm window', room: { top: [0.35, 0.28, 0.22], middle: [0.24, 0.17, 0.12], floor: [0.2, 0.13, 0.09], lamps: [
    [-55, 28, 24, 30, 3, 6.5, 5.2, 3.7], [-55, 28, 1.6, 34, 1, -6, -4.9, -3.5], [70, 20, 10, 40, 5, 1.6, 2, 2.7], [10, 72, 30, 9, 5, 4, 3.5, 2.8], [175, 25, 30, 12, 6, 3, 2.1, 1.3], ...sparks(9, 16, 9)] } },
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Equirectangular picture of a studio, RGBA floats, first row at the bottom. */
export function studioPixels(id: Exclude<StudioId, 'own'>, w = 1024, h = 512): Float32Array {
  const { top, middle, floor, lamps } = STUDIOS[id].room, out = new Float32Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const pitch = ((y + 0.5) / h) * 180 - 90, t = pitch > 0 ? smooth(0, 80, pitch) : smooth(0, 25, -pitch), far = pitch > 0 ? top : floor
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[(y * w + x) * 4 + c] = middle[c] + (far[c] - middle[c]) * t
    for (let x = 0; x < w; x++) out[(y * w + x) * 4 + 3] = 1
    for (const [yaw, p, lw, lh, edge, r, g, b] of lamps) {
      const up = 1 - smooth(lh - edge, lh + edge, Math.abs(pitch - p))
      if (!up) continue
      for (let x = 0; x < w; x++) {
        // three.js starts to count at -X and goes past -Z and +X to +Z
        const d = Math.abs(((((90 - (((x + 0.5) / w) * 360 - 180) - yaw) % 360) + 900) % 360) - 180) * (lw < 5 ? Math.cos((pitch * Math.PI) / 180) : 1)
        const k = up * (1 - smooth(lw - edge, lw + edge, d)), i = (y * w + x) * 4
        if (k) for (let c = 0; c < 3; c++) out[i + c] = Math.max(0.004, out[i + c] + k * [r, g, b][c])
      }
    }
  }
  return out
}

/**
 * Triangle corners with their own normals: smooth on rounded metal, sharp where faces meet at more
 * than `degrees`, such as the rims of stone seats.
 */
export function creased(m: MeshData, degrees = 35): { position: Float32Array; normal: Float32Array } {
  const { positions: p, index: f, adjacency: { start, list } } = m, n = f.length / 3, flat = new Float32Array(f.length), limit = Math.cos((degrees * Math.PI) / 180)
  const size = new Float32Array(n), position = new Float32Array(f.length * 3), normal = new Float32Array(f.length * 3)
  for (let i = 0; i < n; i++) {
    const a = f[i * 3] * 3, b = f[i * 3 + 1] * 3, c = f[i * 3 + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z)
    size[i] = l
    if (l) { flat[i * 3] = x / l; flat[i * 3 + 1] = y / l; flat[i * 3 + 2] = z / l }
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const v = f[i * 3 + k], o = (i * 3 + k) * 3, fx = flat[i * 3], fy = flat[i * 3 + 1], fz = flat[i * 3 + 2]
    let x = 0, y = 0, z = 0
    for (let j = start[v]; j < start[v + 1]; j++) {
      const q = list[j], qx = flat[q * 3], qy = flat[q * 3 + 1], qz = flat[q * 3 + 2]
      if (size[i] && qx * fx + qy * fy + qz * fz < limit) continue
      x += qx * size[q]; y += qy * size[q]; z += qz * size[q]
    }
    const l = Math.hypot(x, y, z) || 1
    for (let c = 0; c < 3; c++) position[o + c] = p[v * 3 + c]
    normal[o] = x / l; normal[o + 1] = y / l; normal[o + 2] = z / l
  }
  return { position, normal }
}

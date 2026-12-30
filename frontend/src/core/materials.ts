export const MATERIALS = {
  clay: { label: 'Clay', color: '#b98d78', roughness: 0.7, metalness: 0 },
  stone: { label: 'Dental stone', color: '#c4b595', roughness: 0.8, metalness: 0 },
  wax: { label: 'Wax', color: '#5f8fa8', roughness: 0.45, metalness: 0 },
  silver: { label: 'Polished silver', color: '#f0eee9', roughness: 0.24, metalness: 1 },
  yellow: { label: 'Yellow gold', color: '#e8b75c', roughness: 0.24, metalness: 1 },
  white: { label: 'White gold', color: '#d8d3c9', roughness: 0.26, metalness: 1 },
  gem: { label: 'Stones', color: '#eef3ff', roughness: 0.06, metalness: 1 },
  rose: { label: 'Rose gold', color: '#dc9a80', roughness: 0.24, metalness: 1 },
  platinum: { label: 'Platinum', color: '#c9c5bd', roughness: 0.2, metalness: 1 },
} as const
export type MaterialId = keyof typeof MATERIALS

/** Changes to the material of one object. */
export interface Finish { color: string; roughness: number; metalness: number; /** strength of what the surface mirrors */ reflect: number }
export const finishOf = (o: { material: MaterialId; finish?: Finish | null }): Finish => o.finish ?? { ...MATERIALS[o.material], reflect: 1 }

/**
 * Stones as they look: refractive index, spread between red and blue light (B to G), body colour per
 * millimetre of a 1 mm stone, and specific gravity.
 */
export const GEMSTONES = {
  moissanite: { label: 'Moissanite', ior: 2.65, spread: 0.104, color: '#fbfcf8', gravity: 3.22 },
  diamond: { label: 'Diamond', ior: 2.417, spread: 0.044, color: '#ffffff', gravity: 3.52 },
  zirconia: { label: 'Cubic zirconia', ior: 2.17, spread: 0.06, color: '#ffffff', gravity: 5.8 },
  ruby: { label: 'Ruby', ior: 1.77, spread: 0.018, color: '#e0142e', gravity: 4 },
  sapphire: { label: 'Blue sapphire', ior: 1.77, spread: 0.018, color: '#1f4fe0', gravity: 4 },
  emerald: { label: 'Emerald', ior: 1.58, spread: 0.014, color: '#0f9f58', gravity: 2.72 },
  amethyst: { label: 'Amethyst', ior: 1.55, spread: 0.013, color: '#9250dd', gravity: 2.65 },
  citrine: { label: 'Citrine', ior: 1.55, spread: 0.013, color: '#f4a622', gravity: 2.65 },
  black: { label: 'Black diamond', ior: 2.417, spread: 0.044, color: '#050506', gravity: 3.52 },
} as const
export type GemstoneId = keyof typeof GEMSTONES

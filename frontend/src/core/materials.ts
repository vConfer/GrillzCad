export const MATERIALS = {
  clay: { label: 'Clay', color: '#b98d78', roughness: 0.7, metalness: 0 },
  stone: { label: 'Dental stone', color: '#c4b595', roughness: 0.8, metalness: 0 },
  wax: { label: 'Wax', color: '#5f8fa8', roughness: 0.45, metalness: 0 },
  silver: { label: 'Silver', color: '#e4e4e6', roughness: 0.24, metalness: 1 },
  yellow: { label: 'Yellow gold', color: '#e8b75c', roughness: 0.24, metalness: 1 },
  white: { label: 'White gold', color: '#d8d3c9', roughness: 0.26, metalness: 1 },
  gem: { label: 'Stones', color: '#eef3ff', roughness: 0.06, metalness: 1 },
  rose: { label: 'Rose gold', color: '#dc9a80', roughness: 0.24, metalness: 1 },
} as const
export type MaterialId = keyof typeof MATERIALS

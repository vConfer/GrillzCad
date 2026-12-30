import type { FalloffCurve } from './falloff'
import type { StampAlpha } from './stamps'

export const BRUSHES = ['clay', 'draw', 'smooth', 'flatten', 'inflate', 'deflate', 'move', 'grab', 'crease', 'pinch',
  'trim', 'scrape', 'polish', 'mask', 'stamp'] as const
export type BrushId = (typeof BRUSHES)[number]

export interface BrushSettings {
  radius: number            // mm
  intensity: number         // 0..1
  falloff: FalloffCurve
  hardness: number          // 0..0.95
  invert: boolean
  pressureRadius: boolean
  pressureIntensity: boolean
  /** surface: push along the averaged surface normal; view: towards the camera; vertex: each point's own normal */
  direction: 'surface' | 'view' | 'vertex'
  /** leave surfaces facing away from the brush alone (the back of a thin grill) */
  frontOnly: boolean
  /** stamp only */
  stamp: StampAlpha
  stampRotation: number     // degrees
}

interface BrushInfo {
  label: string
  hint: string
  invertLabel: string
  defaults?: Partial<BrushSettings>
  /** drag brushes follow the pointer instead of painting dabs */
  drag?: 'anchored' | 'following'
  /** the direction setting has an effect */
  usesDirection?: boolean
}

export const BRUSH_INFO: Record<BrushId, BrushInfo> = {
  clay: { label: 'Clay', hint: 'Builds up a flat layer, filling low spots first', invertLabel: 'Dig', usesDirection: true,
    defaults: { falloff: 'dome' } },
  draw: { label: 'Draw', hint: 'Raises the surface', invertLabel: 'Lower', usesDirection: true },
  smooth: { label: 'Smooth', hint: 'Evens out bumps (hold Shift with any brush)', invertLabel: 'Sharpen detail' },
  flatten: { label: 'Flatten', hint: 'Pulls both high and low areas to the average plane', invertLabel: 'Exaggerate' },
  inflate: { label: 'Inflate', hint: 'Grows the surface outwards along its own normals', invertLabel: 'Deflate' },
  deflate: { label: 'Deflate', hint: 'Shrinks the surface along its own normals', invertLabel: 'Inflate' },
  move: { label: 'Move', hint: 'Pushes the surface along with the pointer', invertLabel: 'Reverse', drag: 'following' },
  grab: { label: 'Grab', hint: 'Picks up an area once and drags it', invertLabel: 'Reverse', drag: 'anchored' },
  crease: { label: 'Crease', hint: 'Cuts a sharp groove', invertLabel: 'Ridge', usesDirection: true,
    defaults: { falloff: 'sharp', radius: 0.8 } },
  pinch: { label: 'Pinch', hint: 'Pulls the surface together to sharpen edges', invertLabel: 'Spread' },
  trim: { label: 'Trim', hint: 'Shaves everything above the plane where the stroke started', invertLabel: 'Fill below',
    defaults: { falloff: 'flat', hardness: 0.6 } },
  scrape: { label: 'Scrape', hint: 'Removes high spots and follows the surface', invertLabel: 'Fill low spots',
    defaults: { falloff: 'flat', hardness: 0.4 } },
  polish: { label: 'Polish', hint: 'Removes fine ripples without shrinking the shape', invertLabel: 'Roughen' },
  mask: { label: 'Mask', hint: 'Protects painted areas from every brush', invertLabel: 'Unmask',
    defaults: { hardness: 0.5, intensity: 0.8, frontOnly: false } },
  stamp: { label: 'Stamp', hint: 'Presses a shape into the surface, one click at a time', invertLabel: 'Engrave',
    usesDirection: true, defaults: { radius: 2, intensity: 0.4 } },
}

export const DEFAULT_BRUSH: BrushSettings = {
  radius: 1.5, intensity: 0.5, falloff: 'smooth', hardness: 0, invert: false, pressureRadius: false,
  pressureIntensity: true, direction: 'surface', frontOnly: true, stamp: { kind: 'round' }, stampRotation: 0,
}

export const brushDefaults = (id: BrushId): BrushSettings => ({ ...DEFAULT_BRUSH, ...BRUSH_INFO[id].defaults })
/** Highest point of a stamp in mm. */
export const stampHeight = (b: Pick<BrushSettings, 'radius' | 'intensity'>) => b.radius * b.intensity * 0.5

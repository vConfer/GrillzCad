import type { Viewport } from './Viewport'

let current: Viewport | null = null
/** The live viewport, for UI code that needs camera or screenshot functions. */
export const viewport = () => current
export const setViewport = (v: Viewport | null) => { current = v }

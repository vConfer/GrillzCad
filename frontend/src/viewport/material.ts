import { DoubleSide, MeshStandardMaterial } from 'three'
import { MATERIALS, type MaterialId } from '../core/materials'

/**
 * Standard PBR material plus two CAD helpers: painted mask areas are darkened, and
 * the back of a surface is red, which makes open or inside-out meshes obvious.
 */
export function createMaterial(id: MaterialId) {
  const { color, roughness, metalness } = MATERIALS[id]
  const m = new MeshStandardMaterial({ color, roughness, metalness, side: DoubleSide })
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float gcMask;\nvarying float vGcMask;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGcMask = gcMask;')
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGcMask;')
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.07, 0.11), vGcMask * 0.8);
        metalnessFactor *= 1.0 - vGcMask * 0.8;
        if (!gl_FrontFacing) { diffuseColor.rgb = vec3(0.36, 0.09, 0.08); metalnessFactor = 0.0; roughnessFactor = 0.8; }`)
  }
  return m
}

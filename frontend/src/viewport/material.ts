import { Color, DataTexture, DoubleSide, MeshStandardMaterial, NearestFilter } from 'three'
import { finishOf, type Finish, type MaterialId } from '../core/materials'

export const BACK = new Color().setRGB(0.36, 0.09, 0.08), BACK_NEUTRAL = new Color().setRGB(0.2, 0.21, 0.23)

/**
 * Standard PBR material plus CAD helpers: painted mask areas are darkened, and
 * labelled areas (teeth, fitting surface) are tinted, and
 * the back of a surface is red, which makes open or inside-out meshes obvious.
 */
export function createMaterial(id: MaterialId, finish: Finish | null = null) {
  const { color, roughness, metalness, reflect } = finishOf({ material: id, finish })
  const m = new MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: reflect, side: DoubleSide })
  const palette = new DataTexture(new Uint8Array(256 * 4), 256, 1)
  palette.magFilter = palette.minFilter = NearestFilter
  palette.needsUpdate = true
  m.userData.palette = palette
  // colour of the back side; neutral while a section shows the inside on purpose
  m.userData.back = { value: BACK.clone() }
  m.addEventListener('dispose', () => palette.dispose())
  m.onBeforeCompile = (s) => {
    s.uniforms.gcPalette = { value: palette }
    s.uniforms.gcBack = m.userData.back
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float gcMask;\nattribute float gcLabel;\nuniform sampler2D gcPalette;\nvarying float vGcMask;\nvarying vec4 vGcTint;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGcMask = gcMask;\nvGcTint = texture2D(gcPalette, vec2((gcLabel + 0.5) / 256.0, 0.5));')
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 gcBack;\nvarying float vGcMask;\nvarying vec4 vGcTint;')
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vGcTint.rgb, vGcTint.a);
        metalnessFactor *= 1.0 - vGcTint.a;
        roughnessFactor = mix(roughnessFactor, 0.6, vGcTint.a);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.07, 0.11), vGcMask * 0.8);
        metalnessFactor *= 1.0 - vGcMask * 0.8;
        if (!gl_FrontFacing) { diffuseColor.rgb = gcBack; metalnessFactor = 0.0; roughnessFactor = 0.8; }`)
  }
  return m
}

/** Colours for the labels of one object: entries of [label, r, g, b, strength], all 0..1. */
export function setPalette(m: MeshStandardMaterial, entries: number[][]) {
  const t = m.userData.palette as DataTexture, d = t.image.data as Uint8Array
  d.fill(0)
  // display colours to linear light
  for (const [l, r, g, b, a] of entries) d.set([r, g, b].map((x) => Math.round(255 * x ** 2.2)).concat(Math.round(255 * a)), l * 4)
  t.needsUpdate = true
}

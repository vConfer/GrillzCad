/**
 * Product pictures. Many slightly different renderings are averaged: the camera moves by parts of a pixel
 * (smooth edges), the lamp wanders over its area (soft shadows) and a second lamp over the whole sky
 * (darker grooves and contact shadows).
 */
import {
  Box3, BufferAttribute, BufferGeometry, Color, DataTexture, DirectionalLight, DoubleSide, EquirectangularReflectionMapping, FloatType, Group, HalfFloatType,
  InstancedMesh, LinearFilter, LinearSRGBColorSpace, Matrix4, Mesh, MeshStandardMaterial, NoToneMapping, OrthographicCamera, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator,
  RepeatWrapping, RGBAFormat, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { finishOf, type Finish } from '../core/materials'
import type { MeshData } from '../core/meshData'
import { creased, photoFinish, studioPixels, type PhotoSettings } from '../core/photo'
import { get, isVisible, type SceneObject } from '../core/store'
import { gemGeometry, type Gem } from '../core/gems'
import { createGemMaterial } from './gemMaterial'

type Cam = PerspectiveCamera | OrthographicCamera
const halton = (i: number, b: number) => { let f = 1, r = 0; for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b) } return r }
const CREASE_LIMIT = 900_000

/** The user's own surroundings, kept for the session. */
let own: { name: string; data: Float32Array; width: number; height: number } | null = null
export const ownSurroundings = () => own?.name ?? null
export async function loadSurroundings(file: File) {
  let data: Float32Array, width: number, height: number
  if (/\.hdr$/i.test(file.name)) {
    const x = new HDRLoader().setDataType(FloatType).parse(await file.arrayBuffer()) as { data: Float32Array; width: number; height: number }
    ;({ width, height } = x)
    data = new Float32Array(width * height * 4) // the first row of the file is at the top
    for (let y = 0; y < height; y++) data.set(x.data.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4)
  } else {
    const b = await createImageBitmap(file), c = document.createElement('canvas'), k = Math.min(1, 2048 / b.width)
    width = c.width = Math.round(b.width * k); height = c.height = Math.round(b.height * k)
    const g = c.getContext('2d')!
    g.drawImage(b, 0, 0, width, height)
    const p = g.getImageData(0, 0, width, height).data
    data = new Float32Array(p.length)
    // the brightest parts of a photo stand for lights
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, o = ((height - 1 - y) * width + x) * 4, l = [0, 1, 2].map((j) => (p[i + j] / 255) ** 2.2), top = Math.max(...l), boost = 1 + 5 * Math.max(0, (top - 0.8) / 0.2) ** 2
      l.forEach((v, j) => (data[o + j] = v * boost))
      data[o + 3] = 1
    }
  }
  if (Math.abs(width / height - 2) > 0.1) throw new Error('This picture is not a full surround view. It has to be twice as wide as it is high.')
  own = { name: file.name, data, width, height }
}

const quad = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
const pass = (uniforms: string, main: string, values: Record<string, { value: unknown }>, defines = '') => new ShaderMaterial({
  uniforms: values, depthTest: false, depthWrite: false, toneMapped: false,
  vertexShader: 'varying vec2 at; void main() { at = position.xy * 0.5 + 0.5; gl_Position = vec4(position, 1.0); }',
  fragmentShader: `${defines}varying vec2 at; ${uniforms} void main() { ${main} }`,
})

export class PhotoRenderer {
  private scene = new Scene()
  private things = new Group()
  private key = new DirectionalLight(0xffffff, 1)
  private sky = new DirectionalLight(0xffffff, 0.0001)
  private light: { id: string; data: Float32Array; map: Texture; soft: WebGLRenderTarget; mean: Color } | null = null
  private creases = new WeakMap<MeshData, { shape: number; geometry: BufferGeometry }>()
  private made: { dispose(): void }[] = []
  private gems: ShaderMaterial[] = []
  readonly box = new Box3()
  private ground: Mesh<PlaneGeometry, ShaderMaterial | MeshStandardMaterial>
  private targets: { w: number; h: number; one: WebGLRenderTarget; sum: [WebGLRenderTarget, WebGLRenderTarget]; mirror: WebGLRenderTarget } | null = null
  private flat = new Scene()
  private screen: Mesh<BufferGeometry, ShaderMaterial>
  private mix = pass('uniform sampler2D one, sum; uniform float share;', 'gl_FragColor = mix(texture2D(sum, at), min(texture2D(one, at), vec4(30.0)), share);', { one: { value: null }, sum: { value: null }, share: { value: 1 } })
  private show = pass(`uniform sampler2D sum; uniform vec3 color; uniform float exposure, fade, clear, aspect;
      vec3 fit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537, b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
      vec3 film(vec3 c) {
        const mat3 A = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777), B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
        return clamp(B * fit(A * (c * exposure / 0.6)), 0.0, 1.0);
      }
      vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`,
    `vec4 s = texture2D(sum, at); float a = clamp(s.a, 0.0, 1.0);
      vec3 c = a > 0.0 ? srgb(film(s.rgb / max(a, 1e-4))) : vec3(0.0);
      vec2 q = (at - vec2(0.5, 0.45)) * vec2(aspect, 1.0);
      vec3 back = color * mix(1.0, mix(1.03, 0.78, smoothstep(0.15, 1.1, length(q))), fade);
      vec3 o = mix(clamp(back, 0.0, 1.0), c, a) + (noise(gl_FragCoord.xy) - 0.5) / 255.0;
      gl_FragColor = clear > 0.5 ? vec4(c, a) : vec4(o, 1.0);`,
    { sum: { value: null }, color: { value: new Color() }, exposure: { value: 1 }, fade: { value: 0 }, clear: { value: 0 }, aspect: { value: 1 } })
  /** pictures averaged so far */
  samples = 0

  constructor(private renderer: WebGLRenderer) {
    this.scene.add(this.things, this.key, this.key.target, this.sky, this.sky.target)
    for (const l of [this.key, this.sky]) { l.castShadow = true; l.shadow.mapSize.set(2048, 2048); l.shadow.bias = -0.0006; l.shadow.normalBias = 0.03 }
    this.sky.shadow.mapSize.set(1024, 1024)
    this.ground = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial({ color: 0xffffff, transparent: true }))
    this.ground.rotation.x = -Math.PI / 2
    this.ground.receiveShadow = true
    this.scene.add(this.ground)
    this.screen = new Mesh(quad, this.mix)
    this.screen.frustumCulled = false
    this.flat.add(this.screen)
    const m = this.ground.material as MeshStandardMaterial
    m.userData = { mirror: { value: null }, strength: { value: 0 }, dark: { value: 0.5 }, size: { value: new Vector2() }, middle: { value: new Vector3() }, reach: { value: 1 } }
    // only the shadow and the reflection of the ground are drawn, so any backdrop shows through
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { gcMirror: m.userData.mirror, gcStrength: m.userData.strength, gcDark: m.userData.dark, gcSize: m.userData.size, gcMiddle: m.userData.middle, gcReach: m.userData.reach })
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGcAt;').replace('#include <project_vertex>', '#include <project_vertex>\nvGcAt = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGcAt; uniform sampler2D gcMirror; uniform float gcStrength, gcDark, gcReach; uniform vec2 gcSize; uniform vec3 gcMiddle;')
        .replace('#include <opaque_fragment>', `
          float gcA = getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowIntensity, directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, vDirectionalShadowCoord[0]);
          float gcB = getShadow(directionalShadowMap[1], directionalLightShadows[1].shadowMapSize, directionalLightShadows[1].shadowIntensity, directionalLightShadows[1].shadowBias, directionalLightShadows[1].shadowRadius, vDirectionalShadowCoord[1]);
          float gcFar = 1.0 - smoothstep(0.55, 1.0, length(vGcAt.xz - gcMiddle.xz) / gcReach);
          float gcShade = gcDark * gcFar * (1.0 - (0.45 + 0.55 * gcA) * (0.15 + 0.85 * gcB));
          vec4 gcSeen = texture2D(gcMirror, vec2(1.0 - gl_FragCoord.x / gcSize.x, gl_FragCoord.y / gcSize.y)) * gcStrength * gcFar;
          gl_FragColor = vec4(gcSeen.rgb, gcSeen.a + gcShade * (1.0 - gcSeen.a));`)
        .replace('#include <premultiplied_alpha_fragment>', '')
    }
    m.premultipliedAlpha = true
  }

  // ---- what is in the picture -----------------------------------------------------------------------
  private metal(f: Finish) {
    const m = new MeshStandardMaterial({ color: f.color, roughness: f.roughness, metalness: f.metalness, side: DoubleSide, envMapIntensity: f.reflect })
    m.shadowSide = DoubleSide
    m.onBeforeCompile = (s) => {
      // the second lamp gives no light; where it is blocked, less of the surroundings can be seen
      s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if NUM_DIR_LIGHT_SHADOWS > 1
          float gcOpen = getShadow(directionalShadowMap[1], directionalLightShadows[1].shadowMapSize, directionalLightShadows[1].shadowIntensity, directionalLightShadows[1].shadowBias, directionalLightShadows[1].shadowRadius, vDirectionalShadowCoord[1]);
          vec3 gcOwn = mix(vec3(0.3), diffuseColor.rgb * 0.45, metalnessFactor);
          radiance *= mix(gcOwn, vec3(1.0), gcOpen);
          irradiance *= gcOpen;
        #endif`)
    }
    this.made.push(m)
    return m
  }
  private shape(m: MeshData) {
    if (m.triangleCount > CREASE_LIMIT) return m.geometry
    let c = this.creases.get(m)
    if (!c || c.shape !== m.shapeVersion) {
      c?.geometry.dispose()
      const { position, normal } = creased(m)
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(position, 3)).setAttribute('normal', new BufferAttribute(normal, 3))
      this.creases.set(m, (c = { shape: m.shapeVersion, geometry: g }))
    }
    return c.geometry
  }
  /** jewels: the group with the stones, prongs and letters of the normal view. */
  sync(jewels: Group, matrixOf: (o: SceneObject) => Matrix4) {
    for (const c of [...this.things.children]) { c.removeFromParent(); c.traverse((x) => (x as InstancedMesh).isInstancedMesh && (x as InstancedMesh).dispose()) }
    this.made.forEach((x) => x.dispose())
    this.made = []; this.gems = []
    const s = get(), seen = s.objects.filter((o) => o.mesh && isVisible(s.objects, o)), pieces = seen.filter((o) => !isScan(o))
    const list = s.photo.scans || !pieces.length ? seen : pieces, shown = new Set(list.map((o) => o.id))
    this.box.makeEmpty()
    for (const o of list) {
      const m = new Mesh(this.shape(o.mesh!), this.metal(photoFinish(o)))
      m.matrixAutoUpdate = false
      m.matrix.copy(matrixOf(o))
      m.castShadow = m.receiveShadow = true
      m.frustumCulled = false
      this.things.add(m)
      this.box.union(o.mesh!.geometry.boundingBox!.clone().applyMatrix4(m.matrix))
    }
    for (const g of jewels.children) {
      const o = s.objects.find((x) => x.id === g.userData.object)
      if (!o || !shown.has(o.id)) continue
      const f = photoFinish(o), out = new Group()
      out.matrixAutoUpdate = false
      out.matrix.copy(g.matrix)
      for (const c of g.children as Mesh[]) {
        if (!c.isMesh) continue
        const many = c as InstancedMesh, gem = c.userData.gem as Gem | undefined
        let n: Mesh
        if (gem) {
          const geometry = gemGeometry(gem, 1), material = createGemMaterial(gem, s.gemstone, new Color(f.color))
          this.made.push(geometry, material)
          this.gems.push(material)
          n = new InstancedMesh(geometry, material, many.count)
        } else n = many.isInstancedMesh ? new InstancedMesh(c.geometry, this.metal(f), many.count) : new Mesh(c.geometry, this.metal(c.userData.engraved ? { ...finishOf({ material: 'clay' }), color: '#2a221a' } : f))
        if (many.isInstancedMesh) (n as InstancedMesh).instanceMatrix.copy(many.instanceMatrix)
        n.matrixAutoUpdate = false
        n.matrix.copy(c.matrix)
        n.castShadow = !gem
        n.receiveShadow = !gem
        n.frustumCulled = false
        n.renderOrder = gem ? 1 : 0 // after the metal, so that hidden stones cost nothing
        out.add(n)
      }
      this.things.add(out)
    }
    this.samples = 0
  }

  private surroundings(p: PhotoSettings) {
    const mine = p.studio === 'own' && own, id = mine ? `own ${mine.name} ${mine.width}` : p.studio === 'own' ? 'studio' : p.studio
    if (this.light?.id === id && (!mine || this.light.data === mine.data)) return this.light
    this.light?.map.dispose(); this.light?.soft.dispose()
    const w = mine ? mine.width : 2048, h = mine ? mine.height : 1024, data = mine ? mine.data : studioPixels(id as 'studio', w, h)
    const map = new DataTexture(data, w, h, RGBAFormat, FloatType)
    map.mapping = EquirectangularReflectionMapping
    map.colorSpace = LinearSRGBColorSpace
    if (this.renderer.extensions.has('OES_texture_float_linear')) map.minFilter = map.magFilter = LinearFilter
    map.wrapS = RepeatWrapping
    map.needsUpdate = true
    const mean = [0, 0, 0]
    let total = 0
    for (let y = 0; y < h; y += 8) { const k = Math.cos(((y + 0.5) / h - 0.5) * Math.PI); for (let x = 0; x < w; x += 8) { total += k; for (let c = 0; c < 3; c++) mean[c] += k * Math.min(20, data[(y * w + x) * 4 + c]) } }
    const maker = new PMREMGenerator(this.renderer), soft = maker.fromEquirectangular(map)
    maker.dispose()
    return (this.light = { id, data, map, soft, mean: new Color(...(mean.map((x) => x / total) as [number, number, number])) })
  }

  private aim(w: number, h: number) {
    if (this.targets?.w === w && this.targets.h === h) return this.targets
    this.free()
    const make = (samples: number, type: typeof FloatType | typeof HalfFloatType, depth: boolean) => new WebGLRenderTarget(w, h, { type, samples, depthBuffer: depth, colorSpace: LinearSRGBColorSpace })
    this.samples = 0
    return (this.targets = { w, h, one: make(4, HalfFloatType, true), sum: [make(0, FloatType, false), make(0, FloatType, false)], mirror: make(4, HalfFloatType, true) })
  }
  private free() { const t = this.targets; if (t) [t.one, t.mirror, ...t.sum].forEach((x) => x.dispose()); this.targets = null }

  // ---- one more picture --------------------------------------------------------------------------------
  step(cam: Cam, w: number, h: number) {
    const r = this.renderer, p = get().photo, t = this.aim(w, h), { soft, map, mean } = this.surroundings(p), i = this.samples
    const was = { tone: r.toneMapping, target: r.getRenderTarget(), alpha: r.getClearAlpha(), color: r.getClearColor(new Color()), shadow: r.shadowMap.enabled }
    r.toneMapping = NoToneMapping
    r.shadowMap.enabled = true
    r.setClearColor(0, 0)
    const turn = (p.turn * Math.PI) / 180
    this.scene.environment = soft.texture
    this.scene.environmentIntensity = p.reflections
    this.scene.environmentRotation.set(0, turn, 0)
    for (const m of this.gems) {
      const u = m.uniforms
      u.env.value = map; u.light.value = p.reflections; u.turn.value = turn
      u.dim.value.copy(mean).multiplyScalar(p.reflections)
      u.wave.value = i ? (i - 1) % 3 : -1
    }
    const center = this.box.isEmpty() ? new Vector3() : this.box.getCenter(new Vector3()), radius = this.box.isEmpty() ? 20 : this.box.getSize(new Vector3()).length() / 2
    // ---- lamps
    const rad = Math.PI / 180, a = 2 * Math.PI * halton(i + 1, 2), spread = p.soft * rad * Math.sqrt(halton(i + 1, 3))
    const yaw = p.keyYaw * rad, pitch = p.keyPitch * rad, dir = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
    const side = new Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(side)
    if (i) dir.addScaledVector(side, Math.cos(a) * Math.tan(spread)).addScaledVector(up, Math.sin(a) * Math.tan(spread)).normalize()
    const z = Math.sqrt(1 - 0.94 * halton(i + 1, 5)), b = 2 * Math.PI * halton(i + 1, 7), toCam = new Vector3(0, 0, 1).applyQuaternion(cam.quaternion)
    // the sky around the direction between up and the viewer, where most of what the metal mirrors comes from
    const over = i ? new Vector3(Math.cos(b) * Math.sqrt(1 - z * z), z, Math.sin(b) * Math.sqrt(1 - z * z)).addScaledVector(toCam, 0.6).normalize() : new Vector3(0, 1, 0).addScaledVector(toCam, 0.6).normalize()
    if (over.y < 0.05) over.setY(0.05).normalize()
    for (const [l, d] of [[this.key, dir], [this.sky, over]] as const) {
      l.position.copy(center).addScaledVector(d, radius * 3)
      l.target.position.copy(center)
      const c = l.shadow.camera, k = radius * 1.25
      c.left = c.bottom = -k; c.right = c.top = k; c.near = radius * 0.5; c.far = radius * 6
      c.updateProjectionMatrix()
      l.shadow.normalBias = 0.0012 * radius
    }
    this.key.intensity = p.key * 1.6
    // ---- camera, moved by part of a pixel
    const eye = cam.clone() as Cam
    if (i) eye.setViewOffset(w, h, halton(i, 2) - 0.5, halton(i, 3) - 0.5, w, h)
    // ---- ground
    const g = this.ground, u = g.material.userData
    g.visible = p.ground !== 'none' && !this.box.isEmpty() && eye.position.y > this.box.min.y
    g.position.set(center.x, this.box.isEmpty() ? 0 : this.box.min.y - radius * 0.002, center.z)
    g.scale.setScalar(radius * 8)
    u.strength.value = 0; u.dark.value = p.shadow; u.size.value.set(w, h); u.middle.value.copy(center); u.reach.value = radius * 3.6
    if (g.visible && p.ground === 'mirror') {
      const flip = eye.clone() as Cam, fwd = new Vector3(0, 0, -1).applyQuaternion(eye.quaternion), top = new Vector3(0, 1, 0).applyQuaternion(eye.quaternion)
      flip.position.y = 2 * g.position.y - flip.position.y
      fwd.y *= -1; top.y *= -1
      flip.up.copy(top)
      flip.lookAt(flip.position.clone().add(fwd))
      flip.clearViewOffset()
      flip.updateMatrixWorld()
      g.visible = false
      const clip = r.clippingPlanes
      r.clippingPlanes = [new Plane(new Vector3(0, 1, 0), -g.position.y)]
      r.setRenderTarget(t.mirror)
      r.clear()
      r.render(this.scene, flip)
      r.clippingPlanes = clip
      g.visible = true
      const fresnel = 0.2 + 0.6 * (1 - Math.abs(fwd.y)) ** 2
      u.mirror.value = t.mirror.texture; u.strength.value = fresnel * 0.75
    } else u.mirror.value = null
    r.setRenderTarget(t.one)
    r.clear()
    r.render(this.scene, eye)
    // ---- average
    this.screen.material = this.mix
    Object.assign(this.mix.uniforms.one, { value: t.one.texture }); this.mix.uniforms.sum.value = t.sum[0].texture
    // the very first picture has no dispersion and hard shadows, so it is dropped as soon as there are others
    this.mix.uniforms.share.value = i < 2 ? 1 : 1 / i
    r.setRenderTarget(t.sum[1])
    r.render(this.flat, eye)
    t.sum.reverse()
    this.samples++
    r.setRenderTarget(was.target)
    r.setClearColor(was.color, was.alpha)
    r.toneMapping = was.tone
    r.shadowMap.enabled = was.shadow
  }

  /** The average so far, onto the screen or into a target. */
  present(target: WebGLRenderTarget | null = null, screen = target === null) {
    const r = this.renderer, p = get().photo, t = this.targets!, u = this.show.uniforms
    this.screen.material = this.show
    u.sum.value = t.sum[0].texture
    // the backdrop has exactly the chosen colour
    u.color.value.setStyle(p.color, LinearSRGBColorSpace)
    u.exposure.value = p.exposure; u.fade.value = p.backdrop === 'fade' ? 1 : 0; u.aspect.value = t.w / t.h
    u.clear.value = !screen && p.backdrop === 'none' ? 1 : 0
    r.setRenderTarget(target)
    r.render(this.flat, this.key.shadow.camera)
    r.setRenderTarget(null)
  }

  /** Picture in its full size. cam already has the right shape. */
  async picture(cam: Cam, w: number, h: number, n: number, progress: (share: number) => boolean): Promise<Blob> {
    const limit = this.renderer.capabilities.maxTextureSize
    if (w > limit || h > limit) throw new Error(`This graphics card can draw at most ${limit} pixels in one direction.`)
    this.free()
    this.samples = 0
    n = Math.ceil((n - 1) / 3) * 3 + 1
    for (let i = 0; i < n; i++) {
      this.step(cam, w, h)
      this.renderer.getContext().finish()
      if (!progress(i / n)) { this.free(); this.samples = 0; throw new DOMException('Cancelled', 'AbortError') }
      await new Promise((r) => setTimeout(r))
    }
    const out = new WebGLRenderTarget(w, h, { depthBuffer: false }), p = get().photo
    this.present(out, false)
    const px = new Uint8Array(w * h * 4)
    this.renderer.readRenderTargetPixels(out, 0, 0, w, h, px)
    out.dispose()
    this.free()
    this.samples = 0
    const c = document.createElement('canvas'), g = c.getContext('2d')!
    c.width = w; c.height = h
    const image = new ImageData(w, h)
    for (let y = 0; y < h; y++) image.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4)
    g.putImageData(image, 0, 0)
    if (p.type === 'jpeg' && p.backdrop === 'none') { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h) }
    return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be saved.'))), `image/${p.type}`, 0.94))
  }

  /** Gives the memory of the graphics card back when the mode is left. */
  close() { this.free(); this.samples = 0 }
}
export const isScan = (o: SceneObject) => o.regions?.kind === 'teeth' || !!o.mesh?.border.includes(1)

import {
  ACESFilmicToneMapping, AmbientLight, ArrowHelper, Box3, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, GridHelper,
  Group, LineBasicMaterial, LineLoop, LineSegments, Matrix4, Mesh, MeshBasicMaterial, Object3D, Plane, PlaneGeometry,
  PMREMGenerator, Points, PointsMaterial, Quaternion, Ray, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, FrontSide,
  type MeshStandardMaterial, type OrthographicCamera,
} from 'three'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { newId, transformObjects, worldBox, type MeshObject } from '../core/actions'
import { curvePoints, editCurve, finishLabels, freeLabel, pick as pickTeeth, pickedTeeth, renumbered, splitTooth, teethOf } from '../core/dental'
import { INNER, labelColor, labelSpots, nameOf } from '../core/regions'
import { currentFit, currentUndercut, FIT_COLORS, fitDirection, fitPair, fitTint, liftMatrix, undercutTint } from '../core/fit'
import type { MeshData } from '../core/meshData'
import { capTriangles, outlinesOf, planeOf } from '../core/section'
import {
  activeMesh, commitStroke, get, isLocked, isVisible, objectById, selectedMeshes, set, toast, useStore, type SceneObject,
} from '../core/store'
import { BRUSH_INFO, type BrushId, type BrushSettings } from '../sculpt/brushes'
import { kernelFor } from '../sculpt/kernels'
import type { SculptKernel, SymmetryAxes } from '../sculpt/kernel'
import { CameraController } from './CameraController'
import { axisOf, footing, gapTo, newStone, paintStones, type Setting, type Stone, type V3 } from '../core/gems'
import { editSetting, keepBeads, metal, placeItem, setStoneTool, setTextTool, settingOf, fillStones, scanOf } from '../core/jewelry'
import { clickDesign, plainOf } from '../core/designs'
import { JewelLayer } from './jewels'
import { PhotoRenderer } from './photo'
import { castingTint, CASTING_COLORS, currentCasting } from '../core/casting'
import { sizeOf } from '../core/photo'
import { surfacePath } from '../core/surfacePath'
import { BACK, BACK_NEUTRAL, createMaterial, setPalette } from './material'

const ACCENT = 0xd9b36c
const FRAME_BUDGET_MS = 18
const CLICK_PX = 5
/** pictures that are averaged while the view stands still */
const PREVIEW_SAMPLES = 96

interface Sample { x: number; y: number; pressure: number }
interface Stroke {
  id: string; mesh: MeshData; kernel: SculptKernel; brush: BrushId; settings: BrushSettings; symmetry: SymmetryAxes
  invert: boolean; toLocal: Matrix4; queue: Sample[]; last: Sample; ended: boolean
  /** drag brushes */
  anchor: Vector3; previous: Vector3; normal: Vector3; plane: Plane
  /** tooth label that is being painted instead of sculpting */
  paint?: number
}
interface Hit { object: SceneObject & { mesh: MeshData }; point: Vector3; normal: Vector3; face: number; distance: number }
interface Shown { node: Mesh<BufferGeometry, MeshStandardMaterial>; mesh: MeshData }

/** The 3D view. Reads the store, and turns pointer input into camera moves, strokes and actions. */
export class Viewport {
  readonly controls: CameraController
  private renderer: WebGLRenderer
  private scene = new Scene()
  private overlay = new Scene()       // drawn last, on top
  private shown = new Map<string, Shown>()
  private previewGroup = new Group()
  private key = new DirectionalLight(0xfffaf0, 1)
  private grid = new Group()
  private raycaster = new Raycaster()
  private gizmo: TransformControls
  private pivot = new Object3D()
  private pivotStart = new Matrix4()
  private cursor: LineLoop
  private box: LineSegments
  private symmetryPlanes: Mesh[] = []
  private slicePlane: Mesh
  private measureLines = new Group()
  private curveLines = new Group()
  private fitLines = new Group()
  private sectionLines = new Group()
  private sectionCaps = new Group()
  private jewels = new JewelLayer()
  private photo: PhotoRenderer | null = null
  private photoStale = true
  private photoBusy = false
  /** share of the full resolution in the photo view, lowered on slow graphics cards; saved pictures are always full */
  private photoScale = 1
  /** stones, prongs or text being changed by the pointer */
  private jewel: { o: MeshObject; setting: Setting; kind: 'drag' | 'paint' | 'erase'; what: 'stones' | 'prongs' | 'items'; ids: string[]; start: Vector3; changed: boolean; last: Vector3 | null } | null = null
  /** curve point being dragged */
  private curveDrag: { index: number; points: [number, number, number][] } | null = null
  /** outline or line being drawn, in canvas pixels */
  private sketch: { points: [number, number][]; done: boolean } | null = null
  private pendingPoint: Vector3 | null = null
  private hoverPoint: Vector3 | null = null
  private pointers = new Map<number, { x: number; y: number }>()
  private gesture: { kind: 'orbit' | 'pan' | 'pinch' | 'stroke' | 'sketch' | 'curve' | 'jewel'; moved: number; startX: number; startY: number; click: boolean } | null = null
  private stroke: Stroke | null = null
  private hover: { x: number; y: number; type: string } | null = null
  private cursorStale = false
  private needsRender = true
  private frameId = 0
  private cleanup: (() => void)[] = []
  private framed = false
  /** called after every rendered frame, for HTML overlays */
  onFrame: (() => void) | null = null

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.autoClear = false
    this.renderer.localClippingEnabled = true
    this.controls = new CameraController(() => this.invalidate())

    const pmrem = new PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture
    pmrem.dispose()
    this.scene.add(this.key, this.key.target, new AmbientLight(0xffffff, 0.15), this.grid, this.previewGroup, this.measureLines, this.sectionCaps, this.jewels.group)

    const fine = new GridHelper(100, 100, 0x3a3e44, 0x3a3e44), coarse = new GridHelper(100, 10, 0x6b7078, 0x4c5057)
    for (const g of [fine, coarse]) {
      const m = g.material as LineBasicMaterial
      m.transparent = true
      m.depthWrite = false
      m.opacity = g === fine ? 0.35 : 0.7
      this.grid.add(g)
    }

    const ring = new BufferGeometry().setFromPoints(Array.from({ length: 64 }, (_, i) =>
      new Vector3(Math.cos((i / 32) * Math.PI), Math.sin((i / 32) * Math.PI), 0)))
    this.cursor = new LineLoop(ring, new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false }))
    this.cursor.visible = false
    this.box = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.9 }))
    this.box.visible = false
    this.overlay.add(this.cursor, this.box)

    const planeMaterial = (color: number, opacity: number) =>
      new MeshBasicMaterial({ color, transparent: true, opacity, side: DoubleSide, depthWrite: false })
    for (const color of [0xe06c5a, 0x79b87a, 0x6a9be0]) {
      const p = new Mesh(new PlaneGeometry(1, 1), planeMaterial(color, 0.1))
      p.visible = false
      this.symmetryPlanes.push(p)
      this.scene.add(p)
    }
    this.slicePlane = new Mesh(new PlaneGeometry(1, 1), planeMaterial(ACCENT, 0.28))
    this.slicePlane.visible = false
    this.scene.add(this.slicePlane)

    this.gizmo = new TransformControls(this.controls.camera, canvas)
    this.gizmo.setSize(0.9)
    this.scene.add(this.pivot)
    this.overlay.add(this.gizmo.getHelper(), this.curveLines, this.fitLines, this.sectionLines)
    this.gizmo.addEventListener('change', () => this.invalidate())
    this.gizmo.addEventListener('objectChange', () => this.dragSelection())
    this.gizmo.addEventListener('mouseDown', () => { this.pivot.updateMatrixWorld(); this.pivotStart.copy(this.pivot.matrixWorld) })
    this.gizmo.addEventListener('mouseUp', () => this.commitGizmo())

    this.listen()
    const watch = <T,>(pick: (s: ReturnType<typeof get>) => T, run: () => void) => {
      this.cleanup.push(useStore.subscribe(pick, run))
      run()
    }
    watch((s) => s.view, () => this.applyView())
    watch((s) => s.objects, () => { this.syncObjects(); this.syncTools() })
    watch((s) => s.preview, () => { this.syncPreview(); this.syncObjects() })
    for (const pick of [(s: any) => s.selection, (s: any) => s.mode, (s: any) => s.gizmoSpace, (s: any) => s.snap,
      (s: any) => s.symmetry, (s: any) => s.slice, (s: any) => s.revision, (s: any) => s.brush, (s: any) => s.brushes, (s: any) => s.teeth, (s: any) => s.designTool, (s: any) => s.fit]) {
      watch(pick, () => this.syncTools())
    }
    for (const pick of [(s: any) => s.objects, (s: any) => s.revision, (s: any) => s.gem, (s: any) => s.gemstone, (s: any) => s.photo.scans, (s: any) => s.mode]) watch(pick, () => { this.photoStale = true; this.syncJewels() })
    watch((s) => s.photo, () => this.invalidate())
    for (const pick of [(s: any) => s.casting.show, (s: any) => s.castResult]) watch(pick, () => this.syncRegions())
    watch((s) => s.measurements, () => this.syncMeasurements())
    for (const pick of [(s: any) => s.objects, (s: any) => s.mode, (s: any) => s.teeth, (s: any) => s.selection, (s: any) => s.fit,
      (s: any) => s.fitResult, (s: any) => s.undercutResult, (s: any) => s.revision]) watch(pick, () => { this.syncRegions(); this.syncFit() })
    for (const pick of [(s: any) => s.objects, (s: any) => s.mode, (s: any) => s.section, (s: any) => s.revision]) watch(pick, () => this.syncSection())
    for (const pick of [(s: any) => s.curve, (s: any) => s.objects, (s: any) => s.mode]) watch(pick, () => this.syncCurve())
    for (const pick of [(s: any) => s.objects, (s: any) => s.mode, (s: any) => s.selection, (s: any) => s.check, (s: any) => s.shaped, (s: any) => s.gem, (s: any) => s.seat,
      (s: any) => s.beads, (s: any) => s.stoneTool, (s: any) => s.prongTool, (s: any) => s.textTool, (s: any) => s.preview, (s: any) => s.fit]) watch(pick, () => this.syncJewels())
    watch((s) => s.outline, () => { if (!get().outline && this.sketch?.done) this.sketch = null; this.invalidate() })
    watch((s) => s.cut.shape, () => { this.sketch = null; this.invalidate() })

    const ro = new ResizeObserver(() => this.resize())
    ro.observe(canvas.parentElement!)
    this.cleanup.push(() => ro.disconnect())
    this.resize()
    const loop = () => { this.frameId = requestAnimationFrame(loop); this.frame() }
    loop()
  }

  dispose() {
    cancelAnimationFrame(this.frameId)
    this.cleanup.forEach((f) => f())
    this.gizmo.dispose()
    this.renderer.dispose()
  }

  invalidate() { this.needsRender = true }
  get idle() { return !this.stroke && !this.gizmo?.dragging }

  // ---- drawing ------------------------------------------------------------------
  private frame() {
    if (this.stroke) this.runStroke()
    this.controls.tick()
    if (this.cursorStale) this.updateCursor()
    const more = get().mode === 'photo' && !this.photoBusy && !!this.photo && !this.needsRender && this.photo.samples < PREVIEW_SAMPLES
    if (this.photoBusy || (!this.needsRender && !more)) return
    if (more) return this.photoStep()
    this.needsRender = false
    if (this.jewelsStale) { this.jewelsStale = false; this.jewels.sync((o) => this.matrixOf(o), this.jewel ? { id: this.jewel.o.id, setting: this.jewel.setting } : this.shown2d) }
    this.render()
  }

  private render() {
    const { view, mode } = get(), cam = this.controls.camera
    if (this.photoBusy) return
    if (mode === 'photo') return this.photoFirst()
    if (this.photo) this.photo.close()
    this.gizmo.camera = cam
    const yaw = (view.lightYaw * Math.PI) / 180, pitch = (view.lightPitch * Math.PI) / 180
    this.key.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
      .applyQuaternion(cam.quaternion).multiplyScalar(500).add(this.controls.target)
    this.key.target.position.copy(this.controls.target)
    this.renderer.clear()
    this.renderer.render(this.scene, cam)
    this.renderer.clearDepth()
    this.renderer.render(this.overlay, cam)
    this.onFrame?.()
  }

  private resize() {
    const el = this.canvas.parentElement!, w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight)
    this.renderer.setPixelRatio(Math.max(0.5, Math.min(2, devicePixelRatio) * get().view.quality))
    this.renderer.setSize(w, h)
    this.controls.resize(w, h)
    this.render() // now, because resizing clears the canvas
  }

  private applyView() {
    const v = get().view
    this.controls.orthoMode = v.projection === 'orthographic'
    this.renderer.toneMappingExposure = v.exposure
    this.scene.environmentIntensity = v.environment
    this.key.intensity = v.keyLight
    this.scene.background = new Color(v.background)
    this.grid.visible = v.grid
    this.syncWireframes()
    this.resize()
  }

  // ---- photo --------------------------------------------------------------------
  /** Part of the view that will be in the picture, in canvas pixels. */
  photoFrame() {
    if (get().mode !== 'photo') return null
    const { width, height } = sizeOf(get().photo), W = this.canvas.clientWidth, H = this.canvas.clientHeight, k = Math.min(W / width, H / height)
    return { x: (W - width * k) / 2, y: (H - height * k) / 2, w: width * k, h: height * k }
  }
  photoChanged() { this.photoStale = true; this.invalidate() }
  private photoFirst() {
    if (this.jewelsStale) { this.jewelsStale = false; this.jewels.sync((o) => this.matrixOf(o), null) }
    this.photo ??= new PhotoRenderer(this.renderer)
    if (this.photoStale) { this.photoStale = false; this.photo.sync(this.jewels.group, (o) => this.matrixOf(o)) }
    this.photo.samples = 0
    this.photoStep()
    this.onFrame?.()
  }
  private photoStep() {
    const size = this.renderer.getDrawingBufferSize(new Vector2())
    const p = this.photo!, k = this.photoScale, start = performance.now()
    p.step(this.controls.camera, Math.max(64, Math.round(size.x * k)), Math.max(64, Math.round(size.y * k)))
    // red, green and blue of the stones come one after the other
    if (p.samples === 1 || p.samples % 3 === 1) p.present()
    else if (p.samples > 6) return
    if (p.samples > 6) return
    const gl = this.renderer.getContext()
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)) // waits until the card is done
    const ms = performance.now() - start
    // the first picture includes making the shaders
    if (p.samples > 1 && ms > 140 && k > 0.2) this.photoScale = Math.max(0.2, k * Math.sqrt(70 / ms))
    else if (p.samples === 6 && ms < 12 && k < 1) this.photoScale = Math.min(1, k * 1.5)
  }
  /** The framed part of the view as a picture of w x h pixels. */
  async photograph(w: number, h: number, samples: number, progress: (share: number) => boolean): Promise<Blob> {
    this.photoFirst()
    const f = this.photoFrame()!, cam = this.controls.camera.clone(), share = f.h / this.canvas.clientHeight
    if ('isPerspectiveCamera' in cam) { cam.fov = (2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360) * share) * 180) / Math.PI; cam.aspect = w / h }
    else { const c = cam as OrthographicCamera, y = ((c.top - c.bottom) / 2) * share; c.top = y; c.bottom = -y; c.right = (y * w) / h; c.left = -c.right }
    cam.updateProjectionMatrix()
    this.photoBusy = true
    try { return await this.photo!.picture(cam, w, h, samples, progress) } finally { this.photoBusy = false; this.invalidate() }
  }

  /** Bring a place into the middle, seen from where the metal faces the camera. */
  lookAt(p: [number, number, number]) {
    const at = new Vector3(...p), o = activeMesh(), n = new Vector3()
    if (o) {
      const m = new Matrix4().fromArray(o.matrix), local = at.clone().applyMatrix4(m.clone().invert()), hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
      o.mesh.bvh.closestPointToPoint(local, hit)
      const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(o.mesh.positions, o.mesh.index[hit.faceIndex * 3 + k] * 3))
      n.copy(b.sub(a).cross(c.sub(a))).transformDirection(m)
    }
    const side = n.lengthSq() > 0.5
    this.controls.animateTo({ target: at, distance: 14, ...(side && { yaw: Math.atan2(n.x, n.z), pitch: Math.max(-1.4, Math.min(1.4, Math.asin(n.y))) }) })
  }

  /** PNG of the current view without helpers. */
  screenshot(): Promise<Blob | null> {
    if (get().mode === 'photo') { this.photoFirst(); return new Promise((r) => this.canvas.toBlob(r, 'image/png')) }
    const helpers = [this.grid, this.measureLines, this.curveLines, this.fitLines, this.sectionLines, ...this.symmetryPlanes, this.slicePlane]
    const was = helpers.map((h) => h.visible)
    helpers.forEach((h) => (h.visible = false))
    this.renderer.clear()
    this.renderer.render(this.scene, this.controls.camera)
    helpers.forEach((h, i) => (h.visible = was[i]))
    const p = new Promise<Blob | null>((r) => this.canvas.toBlob(r, 'image/png'))
    this.invalidate()
    return p
  }

  private jewelsStale = false
  private shown2d: { id: string; setting: Setting } | null = null
  /** A layout that is being changed on the 2D chart and not stored yet. */
  showSetting(o: SceneObject | null, setting?: Setting) { if (o || this.shown2d) { this.shown2d = o && setting ? { id: o.id, setting } : null; this.syncJewels() } }
  private syncJewels() { this.jewelsStale = true; this.invalidate() }

  // ---- scene sync ------------------------------------------------------------------
  private syncObjects() {
    const { objects } = get()
    const live = new Set<string>()
    for (const o of objects) {
      if (!o.mesh) continue
      live.add(o.id)
      let s = this.shown.get(o.id)
      if (!s) {
        const node = new Mesh(o.mesh.geometry, createMaterial(o.material, o.finish))
        node.matrixAutoUpdate = false
        this.scene.add(node)
        this.shown.set(o.id, (s = { node, mesh: o.mesh }))
        node.frustumCulled = false // bounds are only updated after a stroke
        node.userData.material = o.material
        node.userData.finish = o.finish
      }
      if (s.mesh !== o.mesh) {
        s.mesh.dispose() // frees GPU memory only; undo uploads it again
        s.mesh = o.mesh
        s.node.geometry = o.mesh.geometry
      }
      if (s.node.userData.material !== o.material || s.node.userData.finish !== o.finish) {
        s.node.material.dispose()
        s.node.material = createMaterial(o.material, o.finish)
        s.node.userData.material = o.material
        s.node.userData.finish = o.finish
      }
      if (s.node.material.flatShading !== o.flat) { s.node.material.flatShading = o.flat; s.node.material.needsUpdate = true }
      this.placeNode(o, s.node)
    }
    for (const [id, s] of this.shown) {
      if (live.has(id)) continue
      s.node.removeFromParent()
      s.node.material.dispose()
      s.mesh.dispose()
      this.shown.delete(id)
    }
    this.syncWireframes()
    this.updateSceneRadius()
    if (live.size && !this.framed) { this.framed = true; this.focus(true) }
    if (!live.size) this.framed = false
    this.invalidate()
  }

  /** Position and visibility of an object, including what the fit view changes for looking only. */
  private placeNode(o: SceneObject, node: Object3D) {
    const { objects, preview, mode, fit } = get(), pair = mode === 'fit' ? fitPair() : null
    node.matrix.copy(this.matrixOf(o))
    node.matrixWorldNeedsUpdate = true
    node.visible = isVisible(objects, o) && !preview?.hidden.includes(o.id) && !(pair && fit.hideScan && pair.grill && pair.scan?.id === o.id) &&
      !(pair?.grill?.id === o.id && fit.show === 'undercut' && currentUndercut())
  }
  private matrixOf(o: SceneObject) {
    const m = new Matrix4().fromArray(o.matrix), { mode, fit } = get(), r = mode === 'fit' && fit.lift ? currentFit() : null
    return r && r.grill.id === o.id ? m.premultiply(liftMatrix(r, fit.lift)) : m
  }

  private updateSceneRadius() {
    const b = this.visibleBox()
    this.controls.sceneRadius = b.isEmpty() ? 60 : Math.max(b.min.length(), b.max.length())
    this.grid.position.y = b.isEmpty() ? 0 : b.min.y - 0.01
    this.controls.update()
  }

  private visibleBox() {
    const b = new Box3()
    for (const s of this.shown.values()) if (s.node.visible) b.union(s.mesh.geometry.boundingBox!.clone().applyMatrix4(s.node.matrix))
    const p = get().preview
    if (p) for (const m of p.meshes) b.union(m.geometry.boundingBox!.clone().applyMatrix4(new Matrix4().fromArray(p.matrix)))
    return b
  }

  private syncWireframes() {
    const on = get().view.wireframe
    for (const s of this.shown.values()) {
      s.node.material.polygonOffset = on
      s.node.material.polygonOffsetFactor = s.node.material.polygonOffsetUnits = 1
      let w = s.node.userData.wire as Mesh | undefined
      if (on && !w) {
        // shares the vertex buffers, so it follows sculpting
        w = new Mesh(s.node.geometry, new MeshBasicMaterial({ color: 0x101214, wireframe: true, transparent: true, opacity: 0.35 }))
        s.node.add(w)
        s.node.userData.wire = w
      }
      if (w) { w.visible = on; w.geometry = s.node.geometry }
    }
    this.invalidate()
  }

  private syncPreview() {
    const p = get().preview
    for (const c of [...this.previewGroup.children] as Mesh<BufferGeometry, MeshStandardMaterial>[]) {
      c.removeFromParent()
      c.material.dispose()
    }
    p?.meshes.forEach((m, i) => {
      const n = new Mesh(m.geometry, createMaterial(i ? 'wax' : 'yellow'))
      n.material.flatShading = true
      n.matrixAutoUpdate = false
      n.matrix.fromArray(p.matrix)
      this.previewGroup.add(n)
    })
    this.invalidate()
  }

  private syncTools() {
    const s = get(), sel = selectedMeshes(s), transform = s.mode === 'translate' || s.mode === 'rotate' || s.mode === 'scale' ||
      s.mode === 'boolean'
    // ---- gizmo
    const usable = transform && sel.length > 0 && sel.every((o) => !isLocked(s.objects, o) && isVisible(s.objects, o))
    if (usable && !this.gizmo.dragging) {
      const moving = s.mode === 'boolean' ? sel.slice(-1) : sel // the cutter
      this.pivot.position.copy(worldBox(moving).center)
      this.pivot.quaternion.identity()
      if (moving.length === 1 && (s.gizmoSpace === 'local' || s.mode === 'scale')) {
        this.pivot.quaternion.setFromRotationMatrix(new Matrix4().fromArray(moving[0].matrix))
      }
      this.pivot.scale.set(1, 1, 1)
      this.pivot.updateMatrixWorld()
      this.gizmo.setMode(s.mode === 'boolean' ? 'translate' : s.mode as 'translate')
      this.gizmo.setSpace(s.mode === 'scale' ? 'local' : s.gizmoSpace)
      this.gizmo.setTranslationSnap(s.snap ? 0.1 : null)
      this.gizmo.setRotationSnap(s.snap ? Math.PI / 36 : null)
      this.gizmo.setScaleSnap(s.snap ? 0.05 : null)
      this.gizmo.attach(this.pivot)
    } else if (!usable) this.gizmo.detach()

    // ---- selection box
    this.box.visible = sel.length > 0 && !['sculpt', 'teeth', 'grill', 'curve', 'cut', 'fit', 'section', 'stones', 'prongs', 'text', 'cast', 'photo'].includes(s.mode) && !s.preview
    if (this.box.visible) {
      const pts: number[] = []
      for (const o of sel) if (isVisible(s.objects, o)) corners(o.mesh.geometry.boundingBox!, new Matrix4().fromArray(o.matrix), pts)
      this.box.geometry.dispose()
      this.box.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts), 3))
    }

    // ---- symmetry and slice planes
    const active = activeMesh(s)
    this.symmetryPlanes.forEach((p, k) => {
      p.visible = s.mode === 'sculpt' && s.symmetry[k] && !!active
      if (!active || !p.visible) return
      const b = active.mesh.geometry.boundingBox!, size = b.getSize(new Vector3()).length()
      const m = new Matrix4().fromArray(active.matrix)
      p.position.setFromMatrixPosition(m)
      p.quaternion.setFromRotationMatrix(m).multiply(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3().setComponent(k, 1)))
      p.scale.set(size, size, 1)
    })
    this.slicePlane.visible = s.mode === 'slice'
    if (this.slicePlane.visible) {
      const n = new Vector3().setComponent(s.slice.axis, 1)
      const b = sel.length ? worldBox(sel) : { center: new Vector3(), size: new Vector3(60, 60, 60) }
      this.slicePlane.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n)
      this.slicePlane.position.copy(b.center).setComponent(s.slice.axis, s.slice.offset)
      this.slicePlane.scale.setScalar(b.size.length() * 1.05)
    }
    if (s.mode !== 'cut' && s.mode !== 'teeth') this.sketch = null
    if (s.mode !== 'measure') { this.pendingPoint = this.hoverPoint = null; this.syncMeasurements() }
    this.canvas.style.cursor = s.mode === 'measure' || s.mode === 'cut' || s.mode === 'curve' || s.mode === 'section' || (s.mode === 'teeth' && s.teeth.tool === 'split') ? 'crosshair' : 'default'
    this.cursorStale = true
    this.invalidate()
  }

  focus(all = false) {
    const f = this.photoFrame()
    if (f && this.photo) {
      if (this.photoStale) this.photoFirst()
      const b = this.photo.box
      if (!b.isEmpty()) this.controls.frame(b.getCenter(new Vector3()), b.getSize(new Vector3()), [f.w / this.canvas.clientWidth, f.h / this.canvas.clientHeight])
      return
    }
    const sel = all ? [] : selectedMeshes()
    const b = sel.length ? worldBox(sel) : null
    const box = b ? new Box3(b.min, b.max) : this.visibleBox()
    if (box.isEmpty()) return
    this.controls.frame(box.getCenter(new Vector3()), box.getSize(new Vector3()))
  }

  lookFrom(yaw: number, pitch: number) { this.controls.animateTo({ yaw, pitch }) }

  // ---- gizmo --------------------------------------------------------------------------
  private gizmoTargets() {
    const sel = selectedMeshes()
    return get().mode === 'boolean' ? sel.slice(-1) : sel
  }
  private gizmoDelta() {
    this.pivot.updateMatrixWorld()
    return this.pivot.matrixWorld.clone().multiply(this.pivotStart.clone().invert())
  }
  private dragSelection() {
    const s = this.pivot.scale
    s.set(Math.max(0.01, s.x), Math.max(0.01, s.y), Math.max(0.01, s.z)) // no turning inside out
    const d = this.gizmoDelta()
    this.box.visible = false
    for (const o of this.gizmoTargets()) {
      const n = this.shown.get(o.id)?.node
      if (!n) continue
      n.matrix.fromArray(o.matrix).premultiply(d)
      n.matrixWorldNeedsUpdate = true
    }
    this.invalidate()
  }
  private commitGizmo() {
    const d = this.gizmoDelta()
    const still = d.elements.every((x, i) => Math.abs(x - (i % 5 === 0 ? 1 : 0)) < 1e-9)
    if (still) return this.syncTools()
    const label = { rotate: 'Rotate', scale: 'Scale' }[get().mode as string] ?? 'Move'
    transformObjects(label, this.gizmoTargets().map((o) => o.id), d)
    this.syncObjects()
    this.syncTools()
  }

  // ---- picking --------------------------------------------------------------------------
  private rayAt(x: number, y: number): Ray {
    const r = this.canvas.getBoundingClientRect()
    this.raycaster.setFromCamera(new Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), this.controls.camera)
    return this.raycaster.ray
  }

  private pick(x: number, y: number, only?: string): Hit | null {
    const ray = this.rayAt(x, y).clone(), { objects } = get(), eye = ray.origin.clone()
    const cut = this.clipPlane()
    if (cut && cut.distanceToPoint(ray.origin) < 0) { // start where the view opens into the kept half
      const at = ray.intersectPlane(cut, new Vector3())
      if (!at) return null
      ray.origin.copy(at)
    }
    let best: Hit | null = null
    for (const o of objects) {
      if (!o.mesh || (only && o.id !== only) || !this.shown.get(o.id)?.node.visible) continue
      const m = this.matrixOf(o)
      const h = this.cast(o.mesh, ray.clone().applyMatrix4(m.clone().invert()))
      if (!h) continue
      const point = h.point.applyMatrix4(m), distance = point.distanceTo(eye)
      if (cut && cut.distanceToPoint(point) < -1e-6) continue
      if (!best || distance < best.distance) {
        best = { object: o as Hit['object'], point, normal: h.normal.transformDirection(m), face: h.face, distance }
      }
    }
    return best
  }

  private cast(mesh: MeshData, local: Ray) {
    // front faces for solids; open scans can also be hit from behind
    const h = mesh.bvh.raycastFirst(local, FrontSide) ?? mesh.bvh.raycastFirst(local, DoubleSide)
    if (!h || h.faceIndex == null) return null
    const normal = h.face!.normal.clone()
    if (normal.dot(local.direction) > 0) normal.negate()
    return { point: h.point.clone(), normal, face: h.faceIndex }
  }

  // ---- input ------------------------------------------------------------------------------
  private listen() {
    const c = this.canvas
    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
      c.addEventListener(t, f as EventListener, o)
      this.cleanup.push(() => c.removeEventListener(t, f as EventListener, o))
    }
    on('contextmenu', (e) => e.preventDefault())
    on('pointerdown', (e) => this.down(e))
    on('pointermove', (e) => this.move(e))
    on('pointerup', (e) => this.up(e))
    on('pointercancel', (e) => this.up(e, true))
    on('pointerleave', () => { this.hover = null; this.cursorStale = true })
    on('dblclick', (e) => {
      const h = this.pick(e.clientX, e.clientY)
      if (h && get().mode !== 'sculpt') this.controls.animateTo({ target: h.point })
    })
    on('wheel', (e) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      const px = e.deltaY * (e.deltaMode === 1 ? 32 : 1)
      this.controls.zoom(Math.exp(Math.max(-200, Math.min(200, px)) * 0.0014), e.clientX - r.left, e.clientY - r.top)
      this.cursorStale = true
    }, { passive: false })
    const key = () => { this.cursorStale = true }
    addEventListener('keydown', key)
    addEventListener('keyup', key)
    this.cleanup.push(() => { removeEventListener('keydown', key); removeEventListener('keyup', key) })
  }

  private down(e: PointerEvent) {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (this.gizmo.dragging || (this.gizmo.axis && e.button === 0)) return
    this.canvas.setPointerCapture(e.pointerId)
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const start = (kind: NonNullable<Viewport['gesture']>['kind'], click = false) =>
      (this.gesture = { kind, moved: 0, startX: e.clientX, startY: e.clientY, click })

    if (this.pointers.size === 2) { // second finger: the first one was not a stroke
      this.cancelStroke()
      return void start('pinch')
    }
    if (this.pointers.size > 2) return
    if (e.button === 1 || (e.button === 2 && e.shiftKey)) return void start('pan')
    if (e.button === 2 || e.altKey) return void start('orbit')
    if (e.button !== 0) return
    const { mode, teeth, cut } = get()
    if ((mode === 'sculpt' || (mode === 'fit' && get().fit.paint)) && !get().job && this.startStroke(e)) return void start('stroke')
    if (mode === 'teeth' && teeth.tool === 'paint' && !get().job && this.startPaint(e)) return void start('stroke')
    if ((mode === 'teeth' && teeth.tool === 'split') || (mode === 'cut' && cut.shape !== 'polygon')) {
      this.sketch = { points: [this.local(e)], done: false }
      set({ outline: null })
      return void start('sketch')
    }
    if (mode === 'curve' && !get().job && this.grabCurve(e)) return void start('curve')
    if (['stones', 'prongs', 'text'].includes(mode) && !get().job && this.grabJewel(e)) return void start('jewel')
    start('orbit', true)
  }

  private move(e: PointerEvent) {
    this.hover = { x: e.clientX, y: e.clientY, type: e.pointerType }
    this.cursorStale = true
    const p = this.pointers.get(e.pointerId), g = this.gesture
    if (!p || !g) return
    if (g.kind === 'pinch') {
      const before = [...this.pointers.values()]
      const [a, b] = [before[0], before[1]]
      const d0 = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2
      p.x = e.clientX; p.y = e.clientY
      if (before.length < 2) return
      const d1 = Math.hypot(a.x - b.x, a.y - b.y), nx = (a.x + b.x) / 2, ny = (a.y + b.y) / 2
      const r = this.canvas.getBoundingClientRect()
      this.controls.pan(nx - cx, ny - cy)
      if (d1 > 1) this.controls.zoom(d0 / d1, nx - r.left, ny - r.top)
      return
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    p.x = e.clientX; p.y = e.clientY
    g.moved = Math.max(g.moved, Math.hypot(e.clientX - g.startX, e.clientY - g.startY))
    if (g.kind === 'stroke') {
      for (const c of e.getCoalescedEvents?.() ?? [e]) this.queueSample(c)
      if (!e.getCoalescedEvents?.().length) this.queueSample(e)
    } else if (g.kind === 'sketch') this.extendSketch(this.local(e))
    else if (g.kind === 'curve') this.dragCurve(e)
    else if (g.kind === 'jewel') this.dragJewel(e, g.moved)
    else if (g.kind === 'pan') this.controls.pan(dx, dy)
    else if (!g.click || g.moved > CLICK_PX) this.controls.orbit(dx, dy)
  }

  private up(e: PointerEvent, cancelled = false) {
    if (!this.pointers.delete(e.pointerId)) return
    const g = this.gesture
    if (!g) return
    if (g.kind === 'stroke') {
      if (cancelled) this.cancelStroke()
      else if (this.stroke) this.stroke.ended = true
    } else if (g.kind === 'sketch') this.finishSketch(cancelled)
    else if (g.kind === 'curve') this.dropCurve(cancelled || g.moved <= CLICK_PX, e)
    else if (g.kind === 'jewel') this.dropJewel(cancelled || (g.moved <= CLICK_PX && this.jewel?.kind === 'drag'), e)
    else if (g.click && g.moved <= CLICK_PX && !cancelled) this.click(e)
    if (this.pointers.size === 0) this.gesture = null
    else if (g.kind === 'pinch') this.gesture = { kind: 'orbit', moved: 99, startX: 0, startY: 0, click: false }
    if (e.pointerType === 'touch') this.hover = null
  }

  private click(e: PointerEvent) {
    const { mode, selection, measurements } = get()
    if (mode === 'cut') return this.polygonPoint(this.local(e))
    const h = this.pick(e.clientX, e.clientY)
    if (mode === 'measure') {
      if (!h) return
      const p = this.snapPoint(h)
      if (!this.pendingPoint) this.pendingPoint = p
      else {
        const a = this.pendingPoint.toArray() as V3, b = p.toArray() as V3, m = { id: newId(), a, b }
        if (get().measureSurface) {
          const o = h.object, to = new Matrix4().fromArray(o.matrix), back = to.clone().invert(), way = surfacePath(o.mesh, this.pendingPoint.clone().applyMatrix4(back).toArray(), p.clone().applyMatrix4(back).toArray())
          if (!way) toast('error', 'These points lie on separate pieces, so there is no way along the surface.')
          else set({ measurements: [...measurements, { ...m, length: way.length, path: way.points.map((q) => new Vector3(...q).applyMatrix4(to).toArray() as V3) }] })
        } else set({ measurements: [...measurements, m] })
        this.pendingPoint = null
      }
      this.syncMeasurements()
      return
    }
    if (get().preview) return
    if (mode === 'curve' && h) return this.addCurvePoint(h)
    if (mode === 'teeth' && h && this.pickTooth(h)) return
    if (mode === 'stones' || mode === 'prongs' || mode === 'text') return this.clickJewel(e, h)
    if (mode === 'design') {
      if (h?.object.mesh && h.object.regions?.kind !== 'teeth') { if (activeMesh()?.id !== h.object.id) set({ selection: [h.object.id] }); clickDesign(h.object, h.point, e.shiftKey || e.ctrlKey || e.metaKey) }
      return
    }
    if (mode === 'section') { if (h) this.sectionAt(h); return }
    const many = e.shiftKey || e.ctrlKey || e.metaKey || mode === 'boolean'
    if (!h) { if (!many && ['select', 'translate', 'rotate', 'scale'].includes(mode)) set({ selection: [] }); return }
    const id = h.object.id
    if (!many || mode === 'sculpt') set({ selection: [id] })
    else set({ selection: selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id] })
  }

  private snapPoint(h: Hit): Vector3 {
    if (!get().measureSnap) return h.point
    const { positions, index } = h.object.mesh, m = new Matrix4().fromArray(h.object.matrix)
    return [0, 1, 2].map((k) => new Vector3().fromArray(positions, index[h.face * 3 + k] * 3).applyMatrix4(m))
      .reduce((a, b) => (b.distanceTo(h.point) < a.distanceTo(h.point) ? b : a))
  }

  /** Esc: drop what is being drawn. Returns true when there was something. */
  cancelPending() {
    const s = get(), chosen = (s.mode === 'stones' && s.stoneTool.selected.length > 0) || (s.mode === 'prongs' && s.prongTool.selected.length > 0) || (s.mode === 'text' && !!s.textTool.selected)
    if (chosen) set({ stoneTool: { ...s.stoneTool, selected: [] }, prongTool: { ...s.prongTool, selected: [] }, textTool: { ...s.textTool, selected: null, letter: null } })
    const had = !!this.pendingPoint || !!this.sketch || chosen
    this.pendingPoint = null
    this.sketch = null
    if (get().outline) set({ outline: null })
    this.syncMeasurements()
    return had
  }

  // ---- sculpting ------------------------------------------------------------------------------
  private startStroke(e: PointerEvent): boolean {
    const s = get(), active = activeMesh(s)
    const h = this.pick(e.clientX, e.clientY)
    if (!h) return false
    if (!active || h.object.id !== active.id) return false // a click selects the other object
    if (isLocked(s.objects, active)) { toast('info', `'${active.name}' is locked.`); return false }
    const relief = s.mode === 'fit'
    const brush: BrushId = relief ? 'mask' : e.shiftKey && s.brush !== 'smooth' && s.brush !== 'mask' ? 'smooth' : s.brush
    const settings = relief ? { ...s.brushes.mask, radius: s.fit.radius, intensity: 1, invert: false, frontOnly: true } : brush === s.brush ? s.brushes[brush] : { ...s.brushes[brush], radius: s.brushes[s.brush].radius }
    const toLocal = new Matrix4().fromArray(active.matrix).invert()
    const first = sample(e), kernel = kernelFor(active.mesh)
    kernel.begin(brush)
    kernel.guard = active.regions?.kind === 'shell' && active.regions.locked ? INNER : 0
    this.stroke = {
      id: active.id, mesh: active.mesh, kernel, brush, settings, symmetry: relief ? [false, false, false] : s.symmetry,
      invert: settings.invert !== (e.ctrlKey || e.metaKey), toLocal, queue: [first], last: first, ended: false,
      anchor: h.point.clone(), previous: h.point.clone(), normal: h.normal,
      plane: new Plane().setFromNormalAndCoplanarPoint(this.controls.forward(), h.point),
    }
    return true
  }

  /** Add evenly spaced samples from the last position to this one. */
  private queueSample(e: PointerEvent) {
    const s = this.stroke
    if (!s || s.ended || s.brush === 'stamp') return
    const next = sample(e), d = Math.hypot(next.x - s.last.x, next.y - s.last.y)
    if (BRUSH_INFO[s.brush].drag) {
      if (s.brush === 'grab') s.queue.length = 0 // only the latest position matters
      s.queue.push(next)
      s.last = next
      return
    }
    const step = Math.max(1.5, (s.settings.radius / this.controls.mmPerPixel(s.anchor)) * 0.15)
    const n = Math.floor(d / step), from = s.last
    for (let i = 1; i <= n; i++) {
      const t = (i * step) / d
      s.last = { x: from.x + (next.x - from.x) * t, y: from.y + (next.y - from.y) * t, pressure: from.pressure + (next.pressure - from.pressure) * t }
      s.queue.push(s.last)
    }
  }

  /** Work through the queue for a limited time per frame, so the view never freezes. */
  private runStroke() {
    const s = this.stroke!
    const end = performance.now() + FRAME_BUDGET_MS
    const drag = BRUSH_INFO[s.brush].drag
    let changed = false
    while (s.queue.length) {
      const q = s.queue.shift()!
      let center: Vector3, normal: Vector3, delta: Vector3 | undefined
      if (drag) {
        const p = this.rayAt(q.x, q.y).intersectPlane(s.plane, new Vector3())
        if (!p) continue
        center = drag === 'anchored' ? s.anchor : s.previous.clone()
        delta = p.clone().sub(center).transformDirection(s.toLocal).multiplyScalar(p.distanceTo(center))
        if (drag === 'following' && p.distanceTo(center) < 1e-6) continue
        s.previous = p
        normal = s.normal
      } else {
        const h = this.pick(q.x, q.y, s.id)
        if (!h) continue
        center = h.point; normal = h.normal
        s.anchor = h.point
      }
      if (s.paint !== undefined) {
        s.kernel.paintLabel(center.clone().applyMatrix4(s.toLocal), normal.clone().transformDirection(s.toLocal), s.settings.radius, s.paint)
        changed = true
        if (performance.now() > end) break
        continue
      }
      const cam = this.controls
      const view = cam.orthoMode ? cam.forward().negate() : cam.perspective.position.clone().sub(center).normalize()
      s.kernel.dab(s.brush, s.settings, {
        center: center.clone().applyMatrix4(s.toLocal), normal: normal.clone().transformDirection(s.toLocal),
        view: view.transformDirection(s.toLocal), up: cam.up().transformDirection(s.toLocal), delta,
        pressure: q.pressure, invert: s.invert,
      }, s.symmetry)
      changed = true
      if (performance.now() > end) break
    }
    if (changed) {
      s.mesh.upload(s.paint !== undefined ? 'label' : s.brush === 'mask' ? 'mask' : 'shape')
      this.cursorStale = true
      this.invalidate()
    }
    if (s.ended && !s.queue.length) {
      this.stroke = null
      const r = s.kernel.end()
      if (r && s.paint !== undefined) this.commitPaint(s, r)
      else if (r) commitStroke(BRUSH_INFO[s.brush].label, r, (rec, to) => { s.kernel.restore(rec, to); this.invalidate() })
    }
  }

  private cancelStroke() {
    this.sketch = null
    if (this.curveDrag) { this.curveDrag = null; this.syncCurve() }
    if (this.jewel) { this.jewel = null; this.syncJewels() }
    const s = this.stroke
    if (!s) return
    this.stroke = null
    const r = s.kernel.end()
    if (r) s.kernel.restore(r, 'before')
    this.invalidate()
  }

  private updateCursor() {
    this.cursorStale = false
    const s = get(), was = this.cursor.visible
    this.cursor.visible = false
    const h = this.hover
    const free = h && !(this.gesture && this.gesture.kind !== 'stroke') && !this.gizmo.dragging
    if (free && (s.mode === 'sculpt' || (s.mode === 'fit' && s.fit.paint) || (s.mode === 'teeth' && s.teeth.tool === 'paint')) && h.type !== 'touch') {
      const active = activeMesh(s)
      const hit = active && this.pick(h.x, h.y, active.id)
      const drag = this.stroke && BRUSH_INFO[this.stroke.brush].drag
      if (hit || drag) {
        const p = drag ? this.stroke!.previous : hit!.point, n = drag ? this.stroke!.normal : hit!.normal
        this.cursor.position.copy(p).addScaledVector(n, 0.01)
        this.cursor.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n)
        this.cursor.scale.setScalar(s.mode === 'fit' ? s.fit.radius : s.mode === 'teeth' ? s.teeth.radius : s.brushes[s.brush].radius)
        ;(this.cursor.material as LineBasicMaterial).color.set(isLocked(s.objects, active!) ? 0xe5705f : 0xffffff)
        this.cursor.visible = true
      }
      this.canvas.style.cursor = this.cursor.visible ? 'none' : 'default'
    } else if (this.hoverJewel(!!free && h!.type !== 'touch')) {
      this.invalidate()
    } else if (free && s.mode === 'measure') {
      const hit = this.pick(h.x, h.y)
      this.hoverPoint = hit ? this.snapPoint(hit) : null
      this.syncMeasurements()
    }
    if (was || this.cursor.visible) this.invalidate()
  }

  // ---- stones, prongs and text -------------------------------------------------------------------
  /** The metal under the pointer, and the ray and hit in its own coordinates. */
  private onMetal(x: number, y: number, only?: string) {
    const h = this.pick(x, y, only)
    if (!h) return null
    const m = this.matrixOf(h.object), inv = m.clone().invert(), ray = this.rayAt(x, y).clone().applyMatrix4(inv)
    const p = h.point.clone().applyMatrix4(inv)
    return { h, m, ray, p, n: h.normal.clone().transformDirection(inv), far: p.distanceTo(ray.origin), pad: this.controls.mmPerPixel(h.point) * 4 }
  }
  private pickStone(k: NonNullable<ReturnType<Viewport['onMetal']>>) {
    return JewelLayer.pickDisc(settingOf(k.h.object).stones, axisOf, k.ray, k.far, 0)
  }
  private pickProng(k: NonNullable<ReturnType<Viewport['onMetal']>>) {
    return JewelLayer.pickDisc(settingOf(k.h.object).prongs, (p) => new Vector3(...p.n), k.ray, k.far, k.pad)
  }

  /** Start moving what is under the pointer, or a stroke that adds or removes stones. */
  private grabJewel(e: PointerEvent): boolean {
    const s = get(), k = this.onMetal(e.clientX, e.clientY)
    if (!k || k.h.object.id !== activeMesh(s)?.id || !metal(k.h.object, true)) return false
    const o = k.h.object as MeshObject, setting = settingOf(o)
    const begin = (kind: 'drag' | 'paint' | 'erase', what: 'stones' | 'prongs' | 'items', ids: string[]) => { this.jewel = { o, setting, kind, what, ids, start: k.p, changed: false, last: null }; return true }
    if (s.mode === 'stones') {
      const { tool, selected } = s.stoneTool
      if (tool === 'paint' || tool === 'erase') { begin(tool === 'erase' || e.ctrlKey || e.metaKey ? 'erase' : 'paint', 'stones', []); this.brushStones(k); return true }
      const hit = this.pickStone(k)
      if (!hit) return false
      return begin('drag', 'stones', selected.includes(hit.id) ? [hit.id, ...selected.filter((x) => x !== hit.id)] : [hit.id])
    }
    if (s.mode === 'prongs') { const hit = this.pickProng(k); return hit ? begin('drag', 'prongs', [hit.id]) : false }
    const hit = JewelLayer.pickItem(o, k.ray, k.far)
    return hit ? begin('drag', 'items', [hit.id]) : false
  }
  private brushStones(k: NonNullable<ReturnType<Viewport['onMetal']>>) {
    const j = this.jewel!, { stoneTool: t, gem, seat } = get()
    if (j.last && j.last.distanceTo(k.p) < Math.min(0.25, t.radius / 4)) return
    j.last = k.p.clone()
    let stones = j.setting.stones
    if (j.kind === 'erase') stones = stones.filter((x) => new Vector3(...x.p).distanceTo(k.p) > Math.max(t.radius, x.d / 2))
    else {
      const more = paintStones(j.o.mesh, stones, footing(j.o.mesh, k.p, t.diameter / 2, k.n).p, k.n, t.radius, t.diameter, gem, seat, newId)
      if (more.length) stones = [...stones, ...more]
    }
    if (stones === j.setting.stones || stones.length === j.setting.stones.length) return
    j.setting = { ...j.setting, stones }
    j.changed = true
    this.syncJewels()
  }
  private dragJewel(e: PointerEvent, moved: number) {
    const j = this.jewel, k = j && this.onMetal(e.clientX, e.clientY, j.o.id)
    if (!j || !k) return
    if (j.kind !== 'drag') return this.brushStones(k)
    if (moved <= CLICK_PX) return
    j.changed = true
    const base = settingOf(j.o), mesh = j.o.mesh
    const land = <T extends { p: V3; n: V3 }>(x: T, r: number): T => { // the first one follows the pointer, the others keep their distance to it
      const f = footing(mesh, new Vector3(...x.p).add(k.p).sub(j.start), r, k.n)
      return { ...x, p: f.p.toArray(), n: f.n.toArray() }
    }
    if (j.what === 'stones') j.setting = { ...base, stones: base.stones.map((x) => (j.ids.includes(x.id) ? land(x, x.d / 2) : x)) }
    else if (j.what === 'prongs') j.setting = { ...base, prongs: base.prongs.map((x) => (j.ids.includes(x.id) ? { ...land(x, x.d / 2), auto: false } : x)) }
    else j.setting = { ...base, items: base.items.map((x) => (j.ids.includes(x.id) ? land(x, 0.8) : x)) }
    this.syncJewels()
  }
  private dropJewel(still: boolean, e: PointerEvent) {
    const j = this.jewel
    this.jewel = null
    this.syncJewels()
    if (!j) return
    if (still) { if (!j.changed) this.click(e); return }
    if (!j.changed) return
    const n = j.setting.stones.length - settingOf(j.o).stones.length
    if (j.what === 'stones') {
      editSetting(j.o, j.kind === 'drag' ? 'Move stones' : j.kind === 'paint' ? `Paint ${n} stones` : `Erase ${-n} stones`, { stones: j.setting.stones })
      if (j.kind === 'drag') setStoneTool({ selected: j.ids })
    } else if (j.what === 'prongs') { keepBeads(); editSetting(j.o, 'Move prong', { prongs: j.setting.prongs }); set((s) => ({ prongTool: { ...s.prongTool, selected: j.ids } })) }
    else { editSetting(j.o, 'Move text', { items: j.setting.items }); setTextTool({ selected: j.ids[0] }) }
  }

  private clickJewel(e: PointerEvent, h: Hit | null) {
    const s = get(), many = e.shiftKey || e.ctrlKey || e.metaKey
    const clear = () => set({ stoneTool: { ...s.stoneTool, selected: [] }, prongTool: { ...s.prongTool, selected: [] }, textTool: { ...s.textTool, selected: null, letter: null } })
    if (!h) return clear()
    if (activeMesh(s)?.id !== h.object.id) { set({ selection: [h.object.id] }); clear(); if (h.object.setting?.done || h.object.regions?.kind === 'teeth') return }
    const o = metal(h.object), k = o && this.onMetal(e.clientX, e.clientY)
    if (!o || !k) return
    const toggle = (list: string[], id: string) => (many ? (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]) : [id])
    if (s.mode === 'stones') {
      const t = s.stoneTool
      if (this.filling) { const use = this.filling; this.filling = null; this.canvas.style.cursor = 'default'; return use(k.p.toArray()) }
      const hit = this.pickStone(k)
      if (hit) return setStoneTool({ selected: toggle(t.selected, hit.id) })
      if (t.tool !== 'place') return clear()
      const f = footing(o.mesh, k.p, t.diameter / 2, k.n)
      if (f.inner) return toast('info', 'That is the fitting surface. Stones go on the outside.')
      const x = newStone(newId(), f, t.diameter), gap = gapTo(x, settingOf(o).stones, s.gem, s.seat)
      if (gap < s.seat.metal - 0.004) return toast('info', gap < 0 ? 'A stone here would overlap another one.' : `Only ${gap.toFixed(2)} mm of metal would be left between the stones; the setting asks for ${s.seat.metal.toFixed(2)} mm.`)
      editSetting(o, 'Place stone', { stones: [...settingOf(o).stones, x] })
      return setStoneTool({ selected: [x.id] })
    }
    if (s.mode === 'prongs') {
      const t = s.prongTool, hit = this.pickProng(k)
      if (hit && (many || t.tool === 'select' || t.selected.includes(hit.id))) return set({ prongTool: { ...t, selected: toggle(t.selected, hit.id) } })
      if (t.tool !== 'place') return clear()
      const f = footing(o.mesh, k.p, t.d / 2, k.n), id = newId()
      editSetting(o, 'Place prong', { prongs: [...settingOf(o).prongs, { id, p: f.p.toArray(), n: f.n.toArray(), d: t.d, h: t.h, auto: false }] })
      return set({ prongTool: { ...t, selected: [id] } })
    }
    const hit = JewelLayer.pickItem(o, k.ray, k.far)
    if (hit) return setTextTool({ selected: hit.id, letter: s.textTool.selected === hit.id ? hit.letter : null })
    if (s.textTool.selected) return clear()
    placeItem(o, k.p, k.n)
  }
  private filling: ((p: V3) => void) | null = null
  /** The next click on the metal chooses the area to fill. */
  fillNext() { this.pickNext((p) => void fillStones(p)) }
  pickNext(use: (p: V3) => void) { set({ mode: 'stones' }); this.filling = use; this.canvas.style.cursor = 'crosshair' }

  /** What a click would place. Returns true when it shows something or hides it. */
  private hoverJewel(free: boolean): boolean {
    const s = get(), h = this.hover, off = () => this.jewels.showGhost(null)
    const stone = s.mode === 'stones' && s.stoneTool.tool === 'place', brush = s.mode === 'stones' && (s.stoneTool.tool === 'paint' || s.stoneTool.tool === 'erase')
    const prong = s.mode === 'prongs' && s.prongTool.tool === 'place'
    if (!h || !free || this.filling || !(stone || brush || prong)) { if (this.jewel?.kind !== 'paint' && this.jewel?.kind !== 'erase') return off(); if (!h) return off() }
    const k = this.onMetal(h!.x, h!.y)
    if (!k || !metal(k.h.object, true)) return off()
    if (brush || this.jewel) {
      this.cursor.position.copy(k.h.point).addScaledVector(k.h.normal, 0.02)
      this.cursor.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), k.h.normal)
      this.cursor.scale.setScalar(s.stoneTool.radius)
      ;(this.cursor.material as LineBasicMaterial).color.set(s.stoneTool.tool === 'erase' ? 0xe5705f : 0xffffff)
      this.cursor.visible = true
      off()
      return true
    }
    if ((stone ? this.pickStone(k) : this.pickProng(k))) return off()
    const f = footing(k.h.object.mesh, k.p, (stone ? s.stoneTool.diameter : s.prongTool.d) / 2, k.n)
    const x: Stone | null = stone ? newStone('ghost', f, s.stoneTool.diameter) : null
    return this.jewels.showGhost(stone ? 'stone' : 'prong', k.h.object, k.m, f.p, f.n, !f.inner && (!x || gapTo(x, settingOf(k.h.object).stones, s.gem, s.seat) >= s.seat.metal - 0.004))
  }

  // ---- teeth ------------------------------------------------------------------------------------
  /** Tint labelled areas: teeth while working on them, the fitting surface of a grill while it can be edited. */
  private syncRegions() {
    const s = get(), dental = s.mode === 'teeth' || s.mode === 'grill'
    const fit = s.mode === 'fit' ? currentFit() : null, under = s.mode === 'fit' && s.fit.show === 'undercut' ? currentUndercut() : null
    const cast = s.mode === 'cast' ? currentCasting() : null, castMap = cast && castingTint(cast, s.casting.show)
    for (const o of s.objects) {
      const node = this.shown.get(o.id)?.node
      if (!node) continue
      if (cast?.id === o.id && castMap) { o.mesh!.showMap(castMap); setPalette(node.material, CASTING_COLORS); continue }
      const map = fit?.grill.id === o.id ? fitTint(fit, s.fit) : under?.scan.id === o.id ? undercutTint(under, s.fit, o.mesh!.labels) : null
      o.mesh!.showMap(map)
      if (map) { setPalette(node.material, FIT_COLORS); continue }
      const entries: number[][] = []
      if (o.regions?.kind === 'teeth' && (dental || s.mode === 'curve')) {
        const picked = pickedTeeth(o, s.teeth)
        for (const t of o.regions.teeth) entries.push([t.label, ...labelColor(t.label), picked.includes(t.label) ? 0.95 : 0.4])
      } else if (o.regions?.kind === 'shell' && (dental || s.mode === 'sculpt' || s.mode === 'fit')) {
        entries.push([INNER, ...(o.regions.locked ? [0.35, 0.55, 0.85] : [0.85, 0.6, 0.3]), 0.75])
      }
      setPalette(node.material, entries)
    }
    this.invalidate()
  }

  // ---- fit and section ------------------------------------------------------------------------------
  /** Where the grill stands on its way off, the hidden scan, and an arrow along the insertion direction. */
  private syncFit() {
    const s = get()
    for (const o of s.objects) { const n = this.shown.get(o.id)?.node; if (n && !this.gizmo.dragging) this.placeNode(o, n) }
    for (const c of [...this.fitLines.children] as ArrowHelper[]) { c.removeFromParent(); c.dispose() }
    this.invalidate()
    if (s.mode !== 'fit') return
    const { grill, scan } = fitPair(s), on = grill ?? scan
    if (!on || !isVisible(s.objects, on)) return
    const b = worldBox([on]), u = new Vector3(...fitDirection(s.fit)), from = b.center.clone().setY(b.max.y)
    this.fitLines.add(new ArrowHelper(u, from.addScaledVector(u, 2), 12, ACCENT, 3, 1.8))
  }

  /** The half that stays visible, while a section hides the other one. */
  private clipPlane(): Plane | null {
    const { mode, section } = get()
    if (mode !== 'section' || !section.clip) return null
    const p = planeOf(section)
    return new Plane().setFromNormalAndCoplanarPoint(section.flip ? p.normal.negate() : p.normal, p.origin)
  }
  private syncSection() {
    for (const g of [this.sectionLines, this.sectionCaps]) for (const c of [...g.children] as Mesh[]) {
      c.removeFromParent()
      c.geometry.dispose()
      ;(c.material as MeshBasicMaterial).dispose()
    }
    const s = get(), clip = this.clipPlane()
    for (const { node } of this.shown.values()) {
      node.material.clippingPlanes = clip ? [clip] : null
      ;(node.material.userData.back.value as Color).copy(clip ? BACK_NEUTRAL : BACK)
      const wire = node.userData.wire as Mesh<BufferGeometry, MeshBasicMaterial> | undefined
      if (wire) wire.material.clippingPlanes = clip ? [clip] : null
    }
    this.invalidate()
    if (s.mode !== 'section') return
    const plane = planeOf(s.section), v = new Vector3()
    for (const o of s.objects) {
      if (!o.mesh || !isVisible(s.objects, o)) continue
      const lines = outlinesOf(o as MeshObject, s.section), seg: number[] = []
      for (const { points: p, closed } of lines) for (let i = closed ? 0 : 1; i < p.length; i++) for (const q of [p[(i + p.length - 1) % p.length], p[i]]) {
        v.copy(plane.origin).addScaledVector(plane.right, q[0]).addScaledVector(plane.up, q[1])
        seg.push(v.x, v.y, v.z)
      }
      if (!seg.length) continue
      const geometry = (a: number[]) => new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(a), 3))
      const scan = o.regions?.kind === 'teeth'
      this.sectionLines.add(new LineSegments(geometry(seg), new LineBasicMaterial({ color: scan ? 0xf2efe6 : ACCENT, depthTest: false, transparent: true })))
      const cap = clip && !o.mesh.border.includes(1) ? capTriangles(lines, plane) : []
      if (cap.length) this.sectionCaps.add(new Mesh(geometry(cap), new MeshBasicMaterial({ color: scan ? 0xb9b3a4 : 0xb98a3a, side: DoubleSide })))
    }
  }
  /** Put the section through a clicked point; an upright one runs from the front to the back of the tooth there. */
  private sectionAt(h: Hit) {
    const { section } = get(), flat = Math.hypot(h.normal.x, h.normal.z)
    const angle = section.kind === 'upright' && flat > 0.3 ? (Math.atan2(h.normal.x, h.normal.z) * 180) / Math.PI : section.angle
    set({ section: { ...section, angle: Math.round(((angle % 180) + 180) % 180 * 10) / 10, at: h.point.toArray() } })
  }

  private labelAt(h: Hit) {
    const { labels, index } = h.object.mesh
    const l = [0, 1, 2].map((k) => labels[index[h.face * 3 + k]])
    return l[0] === l[1] || l[0] === l[2] ? l[0] : l[1] === l[2] ? l[1] : l[0]
  }

  /** Click on a tooth: pick or unpick it. */
  private pickTooth(h: Hit) {
    const { selection } = get(), o = h.object
    if (selection.length !== 1 || selection[0] !== o.id) set({ selection: [o.id] })
    if (!teethOf(o)) return true
    const l = this.labelAt(h), was = pickedTeeth(o)
    if (l) pickTeeth(o, was.includes(l) ? was.filter((x) => x !== l) : [...was, l])
    return true
  }

  private startPaint(e: PointerEvent): boolean {
    const s = get(), active = activeMesh(s), h = this.pick(e.clientX, e.clientY)
    if (!h || !active || h.object.id !== active.id || active.regions?.kind === 'shell') return false
    if (isLocked(s.objects, active)) { toast('info', `'${active.name}' is locked.`); return false }
    const picked = pickedTeeth(active), gum = s.teeth.paint === 'gum' || e.ctrlKey || e.metaKey
    let paint = 0
    if (!gum && s.teeth.paint === 'new') paint = freeLabel(active.mesh.labels)
    else if (!gum) {
      // continue the tooth under the pointer when nothing is picked
      paint = picked.length === 1 ? picked[0] : this.labelAt(h)
      if (!paint) { toast('info', 'Pick the tooth to extend first, or start the stroke on it.'); return false }
    }
    const kernel = kernelFor(active.mesh), first = sample(e)
    kernel.begin('label')
    this.stroke = {
      id: active.id, mesh: active.mesh, kernel, brush: 'mask', settings: { ...s.brushes.mask, radius: s.teeth.radius }, symmetry: [false, false, false],
      invert: false, toLocal: new Matrix4().fromArray(active.matrix).invert(), queue: [first], last: first, ended: false,
      anchor: h.point.clone(), previous: h.point.clone(), normal: h.normal, plane: new Plane(), paint,
    }
    return true
  }

  private commitPaint(s: Stroke, r: { vertices: Uint32Array; before: Float32Array; after: Float32Array }) {
    const o = objectById(s.id) as MeshObject | undefined
    if (!o?.mesh) return
    const old = teethOf(o), arch = old?.arch ?? get().teeth.arch, left = new Set(s.mesh.labels)
    const fresh = s.paint! > 0 && !old?.teeth.some((t) => t.label === s.paint)
    const teeth = fresh && old?.guide ? [...old.teeth, { label: s.paint!, fdi: 0 }] : fresh ? renumbered(o, s.mesh.labels, arch) : (old?.teeth ?? []).filter((t) => left.has(t.label))
    finishLabels(o, 'Paint teeth', r.vertices, r.before, r.after, { kind: 'teeth', arch, teeth, ...(old?.guide && { guide: true }) }, fresh ? [s.paint!] : undefined)
    if (fresh) set((x) => ({ teeth: { ...x.teeth, paint: 'tooth' } })) // the next stroke extends the new tooth
  }

  // ---- shapes drawn on the screen -----------------------------------------------------------------
  private local(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  private extendSketch(p: [number, number]) {
    const s = this.sketch, { mode, cut } = get()
    if (!s) return
    const a = s.points[0]
    if (mode === 'teeth') s.points = [a, p]
    else if (cut.shape === 'rectangle') s.points = [a, [p[0], a[1]], p, [a[0], p[1]]]
    else if (cut.shape === 'ellipse') {
      const cx = (a[0] + p[0]) / 2, cy = (a[1] + p[1]) / 2, rx = Math.abs(p[0] - a[0]) / 2, ry = Math.abs(p[1] - a[1]) / 2
      // the first point stays the corner of the box around the ellipse
      s.points = [a, ...Array.from({ length: 96 }, (_, i): [number, number] =>
        [cx + rx * Math.cos((i * Math.PI) / 48), cy + ry * Math.sin((i * Math.PI) / 48)])]
    } else {
      const q = s.points[s.points.length - 1]
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 2) s.points.push(p)
    }
    this.invalidate()
  }

  private finishSketch(cancelled: boolean) {
    const s = this.sketch, { mode, cut } = get()
    this.invalidate()
    if (!s || cancelled) { this.sketch = null; return }
    if (mode === 'teeth') { this.sketch = null; this.split(s.points); return }
    if (cut.shape === 'ellipse') s.points = s.points.slice(1)
    this.closeOutline()
  }

  /** Polygon: every click adds a corner; the first corner closes it. */
  private polygonPoint(p: [number, number]) {
    if (get().cut.shape !== 'polygon') return
    if (!this.sketch || this.sketch.done) { this.sketch = { points: [], done: false }; set({ outline: null }) }
    const s = this.sketch
    if (s.points.length > 2 && Math.hypot(p[0] - s.points[0][0], p[1] - s.points[0][1]) < 12) return this.closeOutline()
    s.points.push(p)
    this.invalidate()
  }

  /** Finish the outline and remember it in world space, so the camera may move before the cut. */
  closeOutline() {
    const s = this.sketch
    if (!s || s.done) return
    const xs = s.points.map((p) => p[0]), ys = s.points.map((p) => p[1])
    if (s.points.length < 3 || Math.max(...xs) - Math.min(...xs) < 4 || Math.max(...ys) - Math.min(...ys) < 4) {
      this.sketch = null
      this.invalidate()
      return
    }
    s.done = true
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    const points = s.points.map((p): [number, number] => [(p[0] / w) * 2 - 1, 1 - (p[1] / h) * 2])
    const cam = this.controls.camera, box = this.visibleBox(), c = box.getCenter(new Vector3()), r = box.getSize(new Vector3()).length() / 2 + 1
    const f = this.controls.forward(), eye = cam.getWorldPosition(new Vector3()), d = c.clone().sub(eye).dot(f)
    const ortho = this.controls.orthoMode
    const plane = (depth: number) => {
      const at = (x: number, y: number) => {
        const p = new Vector3(x, y, 0.5).unproject(cam)
        if (ortho) return p.addScaledVector(f, depth - p.clone().sub(eye).dot(f))
        const dir = p.sub(eye)
        return eye.clone().addScaledVector(dir, depth / dir.dot(f))
      }
      const o = at(0, 0)
      return [...o.toArray(), ...at(1, 0).sub(o).toArray(), ...at(0, 1).sub(o).toArray()]
    }
    set({ outline: { points, near: plane(ortho ? d - r : Math.max(0.5, d - r)), far: plane(d + r) } })
  }

  private split(points: [number, number][]) {
    const o = activeMesh() as MeshObject | null
    if (points.length < 2 || !o || !teethOf(o)) { if (!teethOf(o)) toast('info', 'Find or paint the teeth first.'); return }
    const r = this.canvas.getBoundingClientRect(), [a, b] = points
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 8) return
    // the tooth that the line crosses most
    const votes = new Map<number, number>()
    let first: Hit | null = null
    for (let i = 0; i <= 40; i++) {
      const h = this.pick(r.left + a[0] + ((b[0] - a[0]) * i) / 40, r.top + a[1] + ((b[1] - a[1]) * i) / 40, o.id)
      const l = h && this.labelAt(h)
      if (l) { votes.set(l, (votes.get(l) ?? 0) + 1); first ??= h }
    }
    const best = [...votes].sort((x, y) => y[1] - x[1])[0]
    if (!best || !first) return toast('info', 'Draw the line across a coloured tooth.')
    const r1 = this.rayAt(r.left + a[0], r.top + a[1]).clone(), r2 = this.rayAt(r.left + b[0], r.top + b[1]).clone()
    const n = r2.at(100, new Vector3()).sub(r1.origin).cross(r1.direction).normalize()
    splitTooth(o, r1.origin, n, best[0])
  }

  /** Outline or line on the screen in pixels, for the drawing on top of the view. */
  sketchPoints(): { points: [number, number][]; closed: boolean } | null {
    const { outline } = get()
    if (outline && this.sketch?.done !== false) {
      // drawn halfway through the cut, so it stays in place when the camera moves
      const w = this.canvas.clientWidth, h = this.canvas.clientHeight, m = outline.near.map((x, i) => (x + outline.far[i]) / 2)
      return { closed: true, points: outline.points.map(([x, y]) => {
        const p = new Vector3(m[0] + x * m[3] + y * m[6], m[1] + x * m[4] + y * m[7], m[2] + x * m[5] + y * m[8]).project(this.controls.camera)
        return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h] as [number, number]
      }) }
    }
    if (!this.sketch) return null
    const { mode, cut } = get()
    return { points: mode === 'cut' && cut.shape === 'ellipse' ? this.sketch.points.slice(1) : this.sketch.points,
      closed: mode === 'cut' && (cut.shape === 'rectangle' || cut.shape === 'ellipse') }
  }

  // ---- curve on a surface ------------------------------------------------------------------------------
  private curveMatrix() {
    const c = get().curve, o = c && objectById(c.object)
    return c && o?.mesh ? { c, o: o as MeshObject, m: new Matrix4().fromArray(o.matrix) } : null
  }
  private screen(p: Vector3): [number, number] {
    const q = p.clone().project(this.controls.camera)
    return [((q.x + 1) / 2) * this.canvas.clientWidth, ((1 - q.y) / 2) * this.canvas.clientHeight]
  }
  /** Index of the control point under the pointer. */
  private curvePointAt(e: PointerEvent) {
    const k = this.curveMatrix()
    if (!k) return -1
    const [x, y] = this.local(e), reach = e.pointerType === 'touch' ? 22 : 11, eye = this.rayAt(e.clientX, e.clientY).origin.clone()
    let best = -1, near = Infinity
    k.c.points.forEach((p, i) => {
      const w = new Vector3(...p).applyMatrix4(k.m), [a, b] = this.screen(w)
      if (Math.hypot(a - x, b - y) < reach && w.distanceTo(eye) < near) { near = w.distanceTo(eye); best = i }
    })
    return best
  }
  private grabCurve(e: PointerEvent) {
    const i = this.curvePointAt(e), c = get().curve
    if (i < 0 || !c) return false
    this.curveDrag = { index: i, points: c.points.map((p) => [...p]) }
    return true
  }
  private dragCurve(e: PointerEvent) {
    const d = this.curveDrag, k = this.curveMatrix()
    const h = d && k && this.pick(e.clientX, e.clientY, k.o.id)
    if (!d || !k || !h) return
    d.points[d.index] = h.point.applyMatrix4(k.m.clone().invert()).toArray()
    this.syncCurve()
  }
  private dropCurve(still: boolean, e: PointerEvent) {
    const d = this.curveDrag, c = get().curve
    this.curveDrag = null
    if (!d || !c) return
    if (!still) return editCurve('Move curve point', { ...c, points: d.points })
    this.syncCurve()
    // a click on the first point closes the curve; Alt or Shift removes a point
    if (e.shiftKey) editCurve('Remove curve point', c.points.length > 1 ? { ...c, closed: c.closed && c.points.length > 3, points: c.points.filter((_, i) => i !== d.index) } : null)
    else if (d.index === 0 && !c.closed && c.points.length > 2) editCurve('Close curve', { ...c, closed: true })
  }
  private addCurvePoint(h: Hit) {
    const k = this.curveMatrix(), o = h.object
    const p = h.point.clone().applyMatrix4(new Matrix4().fromArray(o.matrix).invert()).toArray()
    if (!k || k.o.id !== o.id) {
      set({ selection: [o.id] })
      return editCurve('Start curve', { object: o.id, points: [p], closed: false })
    }
    const c = k.c
    // near the line: insert there; elsewhere: continue the open curve
    if (c.points.length > 1) {
      const line = curvePoints(o.mesh, c, 0.4), reach = this.controls.mmPerPixel(h.point) * 10
      let best = Infinity, at = 0
      for (let i = 0; i < line.length; i += 3) {
        const d = Math.hypot(line[i] - p[0], line[i + 1] - p[1], line[i + 2] - p[2])
        if (d < best) { best = d; at = i }
      }
      if (best < reach) {
        // which control points lie before that place on the line
        const index = c.points.map((q) => {
          let b = Infinity, j = 0
          for (let i = 0; i < line.length; i += 3) { const d = Math.hypot(line[i] - q[0], line[i + 1] - q[1], line[i + 2] - q[2]); if (d < b) { b = d; j = i } }
          return j
        })
        let n = index.findIndex((j, i) => i > 0 && j > at)
        if (n < 0) n = c.points.length - (c.closed ? 0 : 1)
        return editCurve('Insert curve point', { ...c, points: [...c.points.slice(0, n), p, ...c.points.slice(n)] })
      }
      if (c.closed) return toast('info', 'The curve is closed. Click on the line to add a point, or clear it to start again.')
    }
    editCurve('Add curve point', { ...c, points: [...c.points, p] })
  }
  private syncCurve() {
    for (const c of [...this.curveLines.children] as (LineLoop | Points)[]) {
      c.removeFromParent()
      c.geometry.dispose()
      ;(c.material as LineBasicMaterial).dispose()
    }
    this.invalidate()
    const k = this.curveMatrix()
    if (!k || get().mode !== 'curve') return
    const c = this.curveDrag ? { ...k.c, points: this.curveDrag.points } : k.c
    const g = (a: Float32Array) => new BufferGeometry().setAttribute('position', new BufferAttribute(a, 3))
    if (c.points.length > 1) {
      const line = curvePoints(k.o.mesh, c), seg: number[] = []
      for (let i = 0; i < line.length; i += 3) {
        const j = i + 3 < line.length ? i + 3 : c.closed ? 0 : -1
        if (j >= 0) seg.push(line[i], line[i + 1], line[i + 2], line[j], line[j + 1], line[j + 2])
      }
      const l = new LineSegments(g(new Float32Array(seg)), new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }))
      this.curveLines.add(l)
    }
    const dots = (points: [number, number, number][], color: number, size: number) => {
      const p = new Points(g(new Float32Array(points.flat())), new PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true }))
      p.renderOrder = 11
      this.curveLines.add(p)
    }
    dots(c.points, 0xffffff, 8)
    dots([c.points[0]], c.closed ? 0xffffff : ACCENT, 11)
    for (const x of this.curveLines.children) { x.matrixAutoUpdate = false; x.matrix.copy(k.m); x.matrixWorldNeedsUpdate = true; x.frustumCulled = false }
  }

  /** Tooth numbers in pixels, for the teeth that face the camera. */
  toothLabels(): { x: number; y: number; text: string; picked: boolean }[] {
    const s = get(), chosen = activeMesh(s), o = s.mode === 'design' ? scanOf(plainOf(chosen)) : chosen, r = teethOf(o)
    if (!o || !r || !(s.mode === 'teeth' || s.mode === 'grill' || s.mode === 'design') || !this.shown.get(chosen!.id)?.node.visible) return []
    const m = new Matrix4().fromArray(o.matrix), only = s.mode === 'design' && chosen?.regions?.kind === 'shell' ? chosen.regions.covered : null, picked = s.mode === 'design' ? s.designTool.picked : pickedTeeth(o, s.teeth), forward = this.controls.forward()
    return labelSpots(o.mesh).flatMap((spot) => {
      const t = r.teeth.find((x) => x.label === spot.label)
      if (!t || (only && !only.includes(t.label))) return []
      const n = new Vector3(...spot.normal).transformDirection(m)
      if (n.dot(forward) > 0.35) return []
      const at = new Vector3(...spot.center).applyMatrix4(m), [x, y] = this.screen(at)
      const rect = this.canvas.getBoundingClientRect(), ray = this.rayAt(rect.left + x, rect.top + y).clone()
      const far = at.distanceTo(ray.origin), hit = this.cast(o.mesh, ray.applyMatrix4(m.clone().invert()))
      if (hit && far - hit.point.applyMatrix4(m).distanceTo(this.raycaster.ray.origin) > 8) return [] // behind another tooth
      return [{ x, y, text: nameOf(t, s.teeth.numbering), picked: picked.includes(t.label) }]
    })
  }

  // ---- measurements -----------------------------------------------------------------------------
  private syncMeasurements() {
    for (const c of [...this.measureLines.children] as (LineSegments | Points)[]) {
      c.removeFromParent()
      c.geometry.dispose()
      ;(c.material as LineBasicMaterial).dispose()
    }
    const all = get().measurements, pts = all.flatMap((m) => (m.path ? [] : [...m.a, ...m.b])), ways = all.flatMap((m) => (m.path ?? []).slice(1).flatMap((q, i) => [...m.path![i], ...q]))
    const ends = all.flatMap((m) => (m.path ? [...m.a, ...m.b] : []))
    if (this.pendingPoint) pts.push(...this.pendingPoint.toArray(), ...(this.hoverPoint ?? this.pendingPoint).toArray())
    else if (this.hoverPoint && get().mode === 'measure') pts.push(...this.hoverPoint.toArray(), ...this.hoverPoint.toArray())
    if (pts.length || ways.length) {
      const g = (pts: number[]) => new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts), 3))
      const line = new LineSegments(g([...pts, ...ways]), new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }))
      const dots = new Points(g([...pts, ...ends]), new PointsMaterial({ color: ACCENT, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }))
      line.renderOrder = dots.renderOrder = 10
      line.frustumCulled = dots.frustumCulled = false
      this.measureLines.add(line, dots)
    }
    this.invalidate()
  }

  /** Labels for measurements in pixels, including the one being drawn. */
  measureLabels(): { id: string; x: number; y: number; mm: number }[] {
    const all = get().measurements.map((m) => ({ id: m.id, a: new Vector3(...m.a), b: new Vector3(...m.b), path: m.path, length: m.length }))
    if (this.pendingPoint && this.hoverPoint) all.push({ id: 'pending', a: this.pendingPoint, b: this.hoverPoint, path: undefined, length: undefined })
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    return all.map(({ id, a, b, path, length }) => {
      const p = (path ? new Vector3(...path[path.length >> 1]) : a.clone().add(b).multiplyScalar(0.5)).project(this.controls.camera)
      return { id, x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, mm: length ?? a.distanceTo(b) }
    })
  }
}

const sample = (e: PointerEvent): Sample => ({
  x: e.clientX, y: e.clientY, pressure: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 1,
})

/** Short lines at the eight corners of a box. */
function corners(b: Box3, m: Matrix4, out: number[]) {
  const size = b.getSize(new Vector3()), pad = size.length() * 0.01
  const lo = b.min.clone().subScalar(pad), hi = b.max.clone().addScalar(pad)
  const p = new Vector3()
  for (let i = 0; i < 8; i++) {
    const c = [i & 1 ? hi.x : lo.x, i & 2 ? hi.y : lo.y, i & 4 ? hi.z : lo.z]
    for (let k = 0; k < 3; k++) {
      const d = c.slice()
      d[k] += (i & (1 << k) ? -1 : 1) * Math.max(size.getComponent(k) * 0.12, pad)
      out.push(...p.fromArray(c).applyMatrix4(m).toArray(), ...p.fromArray(d).applyMatrix4(m).toArray())
    }
  }
}

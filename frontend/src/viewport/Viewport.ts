import {
  ACESFilmicToneMapping, AmbientLight, Box3, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, GridHelper,
  Group, LineBasicMaterial, LineLoop, LineSegments, Matrix4, Mesh, MeshBasicMaterial, Object3D, Plane, PlaneGeometry,
  PMREMGenerator, Points, PointsMaterial, Quaternion, Ray, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, FrontSide,
  type MeshStandardMaterial,
} from 'three'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { newId, transformObjects, worldBox } from '../core/actions'
import type { MeshData } from '../core/meshData'
import {
  activeMesh, commitStroke, get, isLocked, isVisible, selectedMeshes, set, toast, useStore, type SceneObject,
} from '../core/store'
import { BRUSH_INFO, type BrushId, type BrushSettings } from '../sculpt/brushes'
import { kernelFor } from '../sculpt/kernels'
import type { SculptKernel, SymmetryAxes } from '../sculpt/kernel'
import { CameraController } from './CameraController'
import { createMaterial } from './material'

const ACCENT = 0xd9b36c
const FRAME_BUDGET_MS = 18
const CLICK_PX = 5

interface Sample { x: number; y: number; pressure: number }
interface Stroke {
  id: string; mesh: MeshData; kernel: SculptKernel; brush: BrushId; settings: BrushSettings; symmetry: SymmetryAxes
  invert: boolean; toLocal: Matrix4; queue: Sample[]; last: Sample; ended: boolean
  /** drag brushes */
  anchor: Vector3; previous: Vector3; normal: Vector3; plane: Plane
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
  private pendingPoint: Vector3 | null = null
  private hoverPoint: Vector3 | null = null
  private pointers = new Map<number, { x: number; y: number }>()
  private gesture: { kind: 'orbit' | 'pan' | 'pinch' | 'stroke'; moved: number; startX: number; startY: number; click: boolean } | null = null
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
    this.controls = new CameraController(() => this.invalidate())

    const pmrem = new PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture
    pmrem.dispose()
    this.scene.add(this.key, this.key.target, new AmbientLight(0xffffff, 0.15), this.grid, this.previewGroup, this.measureLines)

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
    this.overlay.add(this.gizmo.getHelper())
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
      (s: any) => s.symmetry, (s: any) => s.slice, (s: any) => s.revision, (s: any) => s.brush, (s: any) => s.brushes]) {
      watch(pick, () => this.syncTools())
    }
    watch((s) => s.measurements, () => this.syncMeasurements())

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
    if (!this.needsRender) return
    this.needsRender = false
    this.render()
  }

  private render() {
    const { view } = get(), cam = this.controls.camera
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

  /** PNG of the current view without helpers. */
  screenshot(): Promise<Blob | null> {
    const helpers = [this.grid, this.measureLines, ...this.symmetryPlanes, this.slicePlane]
    const was = helpers.map((h) => h.visible)
    helpers.forEach((h) => (h.visible = false))
    this.renderer.clear()
    this.renderer.render(this.scene, this.controls.camera)
    helpers.forEach((h, i) => (h.visible = was[i]))
    const p = new Promise<Blob | null>((r) => this.canvas.toBlob(r, 'image/png'))
    this.invalidate()
    return p
  }

  // ---- scene sync ------------------------------------------------------------------
  private syncObjects() {
    const { objects, preview } = get()
    const live = new Set<string>()
    for (const o of objects) {
      if (!o.mesh) continue
      live.add(o.id)
      let s = this.shown.get(o.id)
      if (!s) {
        const node = new Mesh(o.mesh.geometry, createMaterial(o.material))
        node.matrixAutoUpdate = false
        this.scene.add(node)
        this.shown.set(o.id, (s = { node, mesh: o.mesh }))
        node.frustumCulled = false // bounds are only updated after a stroke
        node.userData.material = o.material
      }
      if (s.mesh !== o.mesh) {
        s.mesh.dispose() // frees GPU memory only; undo uploads it again
        s.mesh = o.mesh
        s.node.geometry = o.mesh.geometry
      }
      if (s.node.userData.material !== o.material) {
        s.node.material.dispose()
        s.node.material = createMaterial(o.material)
        s.node.userData.material = o.material
      }
      if (s.node.material.flatShading !== o.flat) { s.node.material.flatShading = o.flat; s.node.material.needsUpdate = true }
      s.node.matrix.fromArray(o.matrix)
      s.node.matrixWorldNeedsUpdate = true
      s.node.visible = isVisible(objects, o) && !preview?.hidden.includes(o.id)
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
    this.box.visible = sel.length > 0 && s.mode !== 'sculpt' && !s.preview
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
    if (s.mode !== 'measure') { this.pendingPoint = this.hoverPoint = null; this.syncMeasurements() }
    this.canvas.style.cursor = s.mode === 'measure' ? 'crosshair' : 'default'
    this.cursorStale = true
    this.invalidate()
  }

  focus(all = false) {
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
    const ray = this.rayAt(x, y).clone(), { objects } = get()
    let best: Hit | null = null
    for (const o of objects) {
      if (!o.mesh || (only && o.id !== only) || !this.shown.get(o.id)?.node.visible) continue
      const m = new Matrix4().fromArray(o.matrix)
      const h = this.cast(o.mesh, ray.clone().applyMatrix4(m.clone().invert()))
      if (!h) continue
      const point = h.point.applyMatrix4(m), distance = point.distanceTo(ray.origin)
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
    if (get().mode === 'sculpt' && !get().job && this.startStroke(e)) return void start('stroke')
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
    } else if (g.kind === 'pan') this.controls.pan(dx, dy)
    else if (!g.click || g.moved > CLICK_PX) this.controls.orbit(dx, dy)
  }

  private up(e: PointerEvent, cancelled = false) {
    if (!this.pointers.delete(e.pointerId)) return
    const g = this.gesture
    if (!g) return
    if (g.kind === 'stroke') {
      if (cancelled) this.cancelStroke()
      else if (this.stroke) this.stroke.ended = true
    } else if (g.click && g.moved <= CLICK_PX && !cancelled) this.click(e)
    if (this.pointers.size === 0) this.gesture = null
    else if (g.kind === 'pinch') this.gesture = { kind: 'orbit', moved: 99, startX: 0, startY: 0, click: false }
    if (e.pointerType === 'touch') this.hover = null
  }

  private click(e: PointerEvent) {
    const { mode, selection, measurements } = get()
    const h = this.pick(e.clientX, e.clientY)
    if (mode === 'measure') {
      if (!h) return
      const p = this.snapPoint(h)
      if (!this.pendingPoint) this.pendingPoint = p
      else {
        set({ measurements: [...measurements, { id: newId(), a: this.pendingPoint.toArray(), b: p.toArray() }] })
        this.pendingPoint = null
      }
      this.syncMeasurements()
      return
    }
    if (get().preview) return
    const many = e.shiftKey || e.ctrlKey || e.metaKey || mode === 'boolean'
    if (!h) { if (!many && mode !== 'sculpt') set({ selection: [] }); return }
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

  cancelPending() { this.pendingPoint = null; this.syncMeasurements() }

  // ---- sculpting ------------------------------------------------------------------------------
  private startStroke(e: PointerEvent): boolean {
    const s = get(), active = activeMesh(s)
    const h = this.pick(e.clientX, e.clientY)
    if (!h) return false
    if (!active || h.object.id !== active.id) return false // a click selects the other object
    if (isLocked(s.objects, active)) { toast('info', `'${active.name}' is locked.`); return false }
    const brush: BrushId = e.shiftKey && s.brush !== 'smooth' && s.brush !== 'mask' ? 'smooth' : s.brush
    const settings = brush === s.brush ? s.brushes[brush] : { ...s.brushes[brush], radius: s.brushes[s.brush].radius }
    const toLocal = new Matrix4().fromArray(active.matrix).invert()
    const first = sample(e), kernel = kernelFor(active.mesh)
    kernel.begin(brush)
    this.stroke = {
      id: active.id, mesh: active.mesh, kernel, brush, settings, symmetry: s.symmetry,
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
      s.mesh.upload(s.brush === 'mask' ? 'mask' : 'shape')
      this.cursorStale = true
      this.invalidate()
    }
    if (s.ended && !s.queue.length) {
      this.stroke = null
      const r = s.kernel.end()
      if (r) commitStroke(BRUSH_INFO[s.brush].label, r, (rec, to) => { s.kernel.restore(rec, to); this.invalidate() })
    }
  }

  private cancelStroke() {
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
    if (free && s.mode === 'sculpt' && h.type !== 'touch') {
      const active = activeMesh(s)
      const hit = active && this.pick(h.x, h.y, active.id)
      const drag = this.stroke && BRUSH_INFO[this.stroke.brush].drag
      if (hit || drag) {
        const p = drag ? this.stroke!.previous : hit!.point, n = drag ? this.stroke!.normal : hit!.normal
        this.cursor.position.copy(p).addScaledVector(n, 0.01)
        this.cursor.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n)
        this.cursor.scale.setScalar(s.brushes[s.brush].radius)
        ;(this.cursor.material as LineBasicMaterial).color.set(isLocked(s.objects, active!) ? 0xe5705f : 0xffffff)
        this.cursor.visible = true
      }
      this.canvas.style.cursor = this.cursor.visible ? 'none' : 'default'
    } else if (free && s.mode === 'measure') {
      const hit = this.pick(h.x, h.y)
      this.hoverPoint = hit ? this.snapPoint(hit) : null
      this.syncMeasurements()
    }
    if (was || this.cursor.visible) this.invalidate()
  }

  // ---- measurements -----------------------------------------------------------------------------
  private syncMeasurements() {
    for (const c of [...this.measureLines.children] as (LineSegments | Points)[]) {
      c.removeFromParent()
      c.geometry.dispose()
      ;(c.material as LineBasicMaterial).dispose()
    }
    const pts = get().measurements.flatMap((m) => [...m.a, ...m.b])
    if (this.pendingPoint) pts.push(...this.pendingPoint.toArray(), ...(this.hoverPoint ?? this.pendingPoint).toArray())
    else if (this.hoverPoint && get().mode === 'measure') pts.push(...this.hoverPoint.toArray(), ...this.hoverPoint.toArray())
    if (pts.length) {
      const g = () => new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts), 3))
      const line = new LineSegments(g(), new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }))
      const dots = new Points(g(), new PointsMaterial({ color: ACCENT, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }))
      line.renderOrder = dots.renderOrder = 10
      line.frustumCulled = dots.frustumCulled = false
      this.measureLines.add(line, dots)
    }
    this.invalidate()
  }

  /** Labels for measurements in pixels, including the one being drawn. */
  measureLabels(): { id: string; x: number; y: number; mm: number }[] {
    const all = get().measurements.map((m) => ({ id: m.id, a: new Vector3(...m.a), b: new Vector3(...m.b) }))
    if (this.pendingPoint && this.hoverPoint) all.push({ id: 'pending', a: this.pendingPoint, b: this.hoverPoint })
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    return all.map(({ id, a, b }) => {
      const p = a.clone().add(b).multiplyScalar(0.5).project(this.controls.camera)
      return { id, x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, mm: a.distanceTo(b) }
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

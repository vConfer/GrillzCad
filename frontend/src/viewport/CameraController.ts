import { MathUtils, OrthographicCamera, PerspectiveCamera, Quaternion, Vector3, Euler, type Camera } from 'three'

const FOV = 32
const UP_LIMIT = Math.PI / 2

/**
 * Turntable camera with Y up. Perspective and orthographic share the same state, so
 * switching keeps the framing. Zoom keeps the point under the pointer in place.
 */
export class CameraController {
  readonly perspective = new PerspectiveCamera(FOV, 1, 0.1, 1000)
  readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000)
  orthoMode = false
  target = new Vector3()
  yaw = 0.5
  pitch = 0.35
  distance = 160
  sceneRadius = 60
  private width = 1
  private height = 1
  private anim: { from: number[]; to: number[]; start: number; ms: number } | null = null

  constructor(private onChange: () => void) {}

  get camera(): Camera & (PerspectiveCamera | OrthographicCamera) { return this.orthoMode ? this.orthographic : this.perspective }
  /** millimetres per screen pixel at the given point */
  mmPerPixel(at = this.target) {
    const t = Math.tan(MathUtils.degToRad(FOV / 2))
    if (this.orthoMode) return (2 * this.distance * t) / this.height
    const depth = at.clone().sub(this.perspective.position).dot(this.forward())
    return (2 * Math.max(depth, 0.01) * t) / this.height
  }
  forward() { return new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion) }
  up() { return new Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion) }

  resize(w: number, h: number) { this.width = w; this.height = h; this.update() }

  update() {
    const q = new Quaternion().setFromEuler(new Euler(-this.pitch, this.yaw, 0, 'YXZ'))
    const back = new Vector3(0, 0, 1).applyQuaternion(q)
    const depth = this.sceneRadius * 2 + this.target.length() + 100
    const aspect = this.width / this.height
    this.perspective.aspect = aspect
    this.perspective.near = Math.max(this.distance / 200, this.distance - depth)
    this.perspective.far = this.distance + depth * 2
    const half = this.distance * Math.tan(MathUtils.degToRad(FOV / 2))
    Object.assign(this.orthographic, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, near: 0.1, far: depth * 4 })
    this.perspective.position.copy(this.target).addScaledVector(back, this.distance)
    this.orthographic.position.copy(this.target).addScaledVector(back, depth * 2)
    for (const c of [this.perspective, this.orthographic]) {
      c.quaternion.copy(q)
      c.updateProjectionMatrix()
      c.updateMatrixWorld()
    }
    this.onChange()
  }

  orbit(dx: number, dy: number) {
    this.anim = null
    this.yaw -= dx * 0.006
    this.pitch = MathUtils.clamp(this.pitch + dy * 0.006, -UP_LIMIT, UP_LIMIT)
    this.update()
  }

  pan(dx: number, dy: number) {
    this.anim = null
    const k = this.mmPerPixel()
    this.target.addScaledVector(new Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion), -dx * k)
      .addScaledVector(this.up(), dy * k)
    this.update()
  }

  /** factor < 1 zooms in; x, y are pixels from the viewport's top left corner */
  zoom(factor: number, x: number, y: number) {
    this.anim = null
    const next = MathUtils.clamp(this.distance * factor, 0.5, 3000)
    const k = (this.mmPerPixel() * (this.distance - next)) / this.distance
    this.target.addScaledVector(new Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion), (x - this.width / 2) * k)
      .addScaledVector(this.up(), -(y - this.height / 2) * k)
    this.distance = next
    this.update()
  }

  private state = () => [this.yaw, this.pitch, this.distance, this.target.x, this.target.y, this.target.z]

  animateTo(o: { yaw?: number; pitch?: number; distance?: number; target?: Vector3 }, ms = 220) {
    const from = this.state(), t = o.target ?? this.target
    let yaw = o.yaw ?? this.yaw
    yaw += Math.round((this.yaw - yaw) / (2 * Math.PI)) * 2 * Math.PI // the short way round
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 0
    this.anim = { from, to: [yaw, o.pitch ?? this.pitch, o.distance ?? this.distance, t.x, t.y, t.z], start: performance.now(), ms }
    this.onChange()
  }

  /** Advance a running animation. Returns true while it needs more frames. */
  tick(): boolean {
    const a = this.anim
    if (!a) return false
    const t = a.ms ? Math.min(1, (performance.now() - a.start) / a.ms) : 1
    const e = 1 - (1 - t) ** 3
    const v = a.from.map((f, i) => f + (a.to[i] - f) * e)
    ;[this.yaw, this.pitch, this.distance] = v
    this.target.set(v[3], v[4], v[5])
    if (t >= 1) this.anim = null
    this.update()
    return this.anim !== null
  }

  /** Fit a box into the view, or into the middle part of it, looking from the current direction. */
  frame(center: Vector3, size: Vector3, share: [number, number] = [1, 1]) {
    const q = this.camera.quaternion, half = size.clone().multiplyScalar(0.5)
    const extent = (x: number, y: number, z: number) => {
      const a = new Vector3(x, y, z).applyQuaternion(q)
      return Math.abs(a.x) * half.x + Math.abs(a.y) * half.y + Math.abs(a.z) * half.z
    }
    const t = Math.tan(MathUtils.degToRad(FOV / 2)), aspect = this.width / this.height
    const fit = Math.max(extent(0, 1, 0) / share[1], extent(1, 0, 0) / aspect / share[0], 0.25) / t
    this.animateTo({ target: center.clone(), distance: fit * 1.2 + (this.orthoMode ? 0 : extent(0, 0, 1)) })
  }
}

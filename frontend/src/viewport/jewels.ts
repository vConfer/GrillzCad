/** Draws stones, prongs, text and logos of the objects in the scene, and finds what lies under the pointer. */
import {
  BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, InstancedMesh, LineBasicMaterial, LineLoop, Matrix4, Mesh, MeshStandardMaterial, Vector3,
  type Ray,
} from 'three'
import { axisOf, gemGeometry, girdleDepth, poseAt, prongGeometry, type Gem, type Prong, type Setting, type Stone, type V3 } from '../core/gems'
import { currentCheck, shapedOf } from '../core/jewelry'
import { finishOf, GEMSTONES } from '../core/materials'
import { activeMesh, get, isVisible, type SceneObject } from '../core/store'

const PICKED = new Color(0xffc24a), THROUGH = new Color(0xff3b30), THIN = new Color(0xffa040), PLAIN = new Color(0xffffff)
const local = (p: V3) => new Vector3(...p)

export class JewelLayer {
  readonly group = new Group()
  private stoneMaterial = new MeshStandardMaterial({ color: 0xf2f6ff, metalness: 0.92, roughness: 0.06, flatShading: true, envMapIntensity: 1.7 })
  private gem: { of: Gem; geometry: BufferGeometry } | null = null
  /** stands under the pointer before a stone or prong is placed */
  readonly ghost = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.2, transparent: true, opacity: 0.75, flatShading: true }))
  private ghostKey = ''

  constructor() { this.ghost.visible = false; this.ghost.matrixAutoUpdate = false; this.ghost.frustumCulled = false; this.group.add(this.ghost) }

  gemGeometry() {
    const { gem } = get()
    if (this.gem?.of !== gem) { this.gem?.geometry.dispose(); this.gem = { of: gem, geometry: gemGeometry(gem) } }
    return this.gem!.geometry
  }

  /** live: a setting that is being changed by the pointer and not stored yet. */
  sync(matrixOf: (o: SceneObject) => Matrix4, live: { id: string; setting: Setting } | null) {
    for (const c of [...this.group.children]) {
      if (c === this.ghost) continue
      c.removeFromParent()
      c.traverse((x) => {
        const m = x as Mesh
        if (m.isMesh && m.userData.own) m.geometry.dispose()
        if (m.userData.material) (m.material as MeshStandardMaterial).dispose()
        if ((m as InstancedMesh).isInstancedMesh) (m as InstancedMesh).dispose()
      })
    }
    const s = get(), active = activeMesh(s)
    this.stoneMaterial.color.set(s.gemstone === 'moissanite' ? 0xf2f6ff : GEMSTONES[s.gemstone].color)
    for (const o of s.objects) {
      const st = live?.id === o.id ? live.setting : o.setting
      if (!st || !o.mesh || !isVisible(s.objects, o) || s.preview?.hidden.includes(o.id)) continue
      const g = new Group()
      g.userData.object = o.id
      g.matrixAutoUpdate = false
      g.matrix.copy(matrixOf(o))
      this.group.add(g)
      this.stones(g, st, o === active && s.mode === 'stones' ? new Set(s.stoneTool.selected) : new Set(), o)
      if (st.done) continue // prongs and letters are part of the metal
      this.prongs(g, st, o === active && s.mode === 'prongs' ? new Set(s.prongTool.selected) : new Set(), o)
      this.items(g, st, o, o === active && s.mode === 'text' ? s.textTool.selected : null)
    }
  }

  /** How far the stone's girdle stands from the surface in the view. */
  private offset(s: Stone, st: Setting) {
    const { gem, seat, stoneTool } = get(), done = st.done
    if (!done && stoneTool.raised) return s.lift + s.d * 0.02
    return s.lift - girdleDepth(s.d, done?.gem ?? gem, done?.seat ?? seat)
  }

  private stones(g: Group, st: Setting, picked: Set<string>, o: SceneObject) {
    if (!st.stones.length) return
    const own = st.done ? gemGeometry(st.done.gem) : this.gemGeometry()
    const m = new InstancedMesh(own, this.stoneMaterial, st.stones.length), check = st.done ? null : currentCheck(o), { seat, mode } = get()
    m.userData.own = !!st.done
    m.userData.gem = st.done?.gem ?? get().gem
    const show = check && (mode === 'stones' || mode === 'prongs')
    st.stones.forEach((s, i) => {
      const n = axisOf(s)
      m.setMatrixAt(i, poseAt(local(s.p).addScaledVector(n, this.offset(s, st)), n, s.d))
      const bad = show ? (check.left[i] <= 0.005 || check.between[i] <= 0 ? THROUGH : check.left[i] < seat.floor - 0.005 || check.between[i] < seat.metal - 0.02 ? THIN : PLAIN) : PLAIN
      m.setColorAt(i, picked.has(s.id) ? PICKED : bad)
    })
    m.instanceMatrix.setUsage(DynamicDrawUsage)
    m.frustumCulled = false
    g.add(m)
  }

  private prongs(g: Group, st: Setting, picked: Set<string>, o: SceneObject) {
    const { beads } = get(), sizes = new Map<string, Prong[]>()
    for (const p of st.prongs) { const k = `${p.d.toFixed(2)} ${p.h.toFixed(2)}`; sizes.set(k, [...(sizes.get(k) ?? []), p]) }
    const { color, roughness, metalness } = finishOf(o)
    for (const list of sizes.values()) {
      const material = new MeshStandardMaterial({ color, roughness, metalness })
      const m = new InstancedMesh(prongGeometry(list[0].d, list[0].h, beads), material, list.length)
      m.userData.own = m.userData.material = true
      m.frustumCulled = false
      list.forEach((p, i) => { m.setMatrixAt(i, poseAt(local(p.p), local(p.n))); m.setColorAt(i, picked.has(p.id) ? new Color(1, 0.35, 0.1) : PLAIN) })
      g.add(m)
    }
  }

  private items(g: Group, st: Setting, o: SceneObject, selected: string | null) {
    const { color, roughness, metalness } = finishOf(o)
    for (const x of st.items) {
      // while the letters are being made again the last ones follow along
      const r = shapedOf(o, x) ?? get().shaped[x.id]
      if (!r?.positions || !r.index) continue
      const b = new BufferGeometry().setAttribute('position', new BufferAttribute(r.positions, 3)).setIndex(new BufferAttribute(r.index, 1))
      const material = x.raised ? new MeshStandardMaterial({ color: x.id === selected ? 0xffd27a : color, roughness, metalness, flatShading: true })
        : new MeshStandardMaterial({ color: x.id === selected ? 0xe0803a : 0x5b4a38, roughness: 0.8, metalness: 0.1, flatShading: true })
      const m = new Mesh(b, material)
      m.userData.own = m.userData.material = true
      m.userData.engraved = !x.raised
      m.frustumCulled = false
      m.matrixAutoUpdate = false
      if (r.item.p !== x.p) m.matrix.copy(poseAt(local(x.p), local(x.n)).multiply(poseAt(local(r.item.p), local(r.item.n)).invert()))
      g.add(m)
      const letter = get().textTool.letter
      if (x.id === selected && letter !== null && r.letters[letter]) {
        const line = new LineLoop(new BufferGeometry().setFromPoints(r.letters[letter].box.map(local)), new LineBasicMaterial({ color: 0xffffff, depthTest: false }))
        line.matrixAutoUpdate = false
        line.matrix.copy(m.matrix)
        line.userData.own = line.userData.material = true
        g.add(line)
      }
    }
  }

  // ---- pointer --------------------------------------------------------------------------------------
  /** Show what a click would place. Red when it does not fit. */
  showGhost(kind: 'stone' | 'prong' | null, o?: SceneObject, matrix?: Matrix4, p?: Vector3, n?: Vector3, ok = true) {
    const was = this.ghost.visible
    this.ghost.visible = !!kind
    if (!kind || !p || !n || !matrix || !o) return was
    const { stoneTool: t, prongTool: q, beads, gem, seat } = get(), key = kind === 'stone' ? 'stone' : `${q.d} ${q.h} ${beads.shape} ${beads.taper}`
    if (kind === 'stone') { if (this.ghost.userData.own) this.ghost.geometry.dispose(); this.ghost.geometry = this.gemGeometry(); this.ghost.userData.own = false }
    else if (key !== this.ghostKey || !this.ghost.userData.own) { if (this.ghost.userData.own) this.ghost.geometry.dispose(); this.ghost.geometry = prongGeometry(q.d, q.h, beads); this.ghost.userData.own = true }
    this.ghostKey = key
    const at = kind === 'stone' ? p.clone().addScaledVector(n, t.raised ? t.diameter * 0.02 : -girdleDepth(t.diameter, gem, seat)) : p
    this.ghost.matrix.copy(matrix).multiply(poseAt(at, n, kind === 'stone' ? t.diameter : 1))
    this.ghost.matrixWorldNeedsUpdate = true
    ;(this.ghost.material as MeshStandardMaterial).color.set(ok ? 0xffffff : 0xff4030)
    return true
  }

  /** Stone or prong under a ray in object coordinates; `limit` is the distance to the metal. */
  static pickDisc<T extends { id: string; p: V3; d: number }>(list: T[], axis: (x: T) => Vector3, ray: Ray, limit: number, pad: number): T | null {
    let best: T | null = null, near = Infinity
    for (const x of list) {
      const n = axis(x), c = local(x.p), down = n.dot(ray.direction)
      if (down > -0.05) continue
      const t = c.clone().sub(ray.origin).dot(n) / down
      if (t < 0 || t > limit + x.d + 0.5 || t > near) continue
      if (ray.at(t, new Vector3()).distanceTo(c) <= x.d / 2 + pad) { best = x; near = t }
    }
    return best
  }
  static pickItem(o: SceneObject, ray: Ray, limit: number): { id: string; letter: number } | null {
    for (const x of o.setting?.items ?? []) {
      const r = shapedOf(o, x)
      for (const [i, l] of (r?.letters ?? []).entries()) {
        const [a, b, c, d] = l.box.map(local), out = new Vector3()
        const h = ray.intersectTriangle(a, b, c, false, out) ?? ray.intersectTriangle(a, c, d, false, out)
        if (h && h.distanceTo(ray.origin) < limit + 1.5) return { id: x.id, letter: i }
      }
    }
    return null
  }
}

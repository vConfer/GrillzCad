import { BufferAttribute, BufferGeometry, Box3, DynamicDrawUsage, Matrix4, Sphere } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { prepare, type Prepared } from './prepare'
import { computeNormals, type Adjacency } from './topology'

const BLOCK = 1024 // vertices per GPU upload block

/**
 * The editable mesh of one object. Positions are millimetres in the object's own
 * coordinates; the object matrix only holds rotation and translation, so lengths
 * here are real lengths. Sculpting changes the arrays in place; every other
 * operation creates a new MeshData.
 */
export class MeshData {
  readonly geometry = new BufferGeometry()
  readonly bvh: MeshBVH
  readonly mask: Float32Array
  /** teeth on a scan, or the inner surface of a grill; 0 = nothing (see regions.ts) */
  readonly labels: Uint8Array
  readonly normals: Float32Array
  readonly adjacency: Adjacency
  readonly border: Uint8Array
  /** changes with every edit; used to know when saved or cached results are stale */
  version = 0
  labelVersion = 0
  /** changes only when points move */
  shapeVersion = 0
  private dirty: Uint8Array
  private labelColors: BufferAttribute
  private map: BufferAttribute | null = null

  constructor(readonly positions: Float32Array, readonly index: Uint32Array, p: Prepared, mask?: Float32Array, labels?: Uint8Array) {
    const n = positions.length / 3
    this.normals = p.normals
    this.adjacency = p.adjacency
    this.border = p.border
    this.mask = mask && mask.length === n ? mask : new Float32Array(n)
    this.labels = labels && labels.length === n ? labels : new Uint8Array(n)
    this.dirty = new Uint8Array(Math.ceil(n / BLOCK))
    const g = this.geometry
    const attribute = (a: Float32Array | Uint8Array, size: number) => new BufferAttribute(a, size).setUsage(DynamicDrawUsage)
    g.setAttribute('position', attribute(positions, 3))
    g.setAttribute('normal', attribute(this.normals, 3))
    g.setAttribute('gcMask', attribute(this.mask, 1))
    this.labelColors = attribute(this.labels, 1)
    g.setAttribute('gcLabel', this.labelColors)
    g.setIndex(new BufferAttribute(index, 1))
    this.bvh = MeshBVH.deserialize(p.bvh, g, { setIndex: false })
    this.updateBounds()
  }

  get vertexCount() { return this.positions.length / 3 }
  get triangleCount() { return this.index.length / 3 }
  get hasLabels() { return this.labels.some((x) => x > 0) }

  /** Approximate memory in bytes, used to limit the undo history. */
  get bytes() {
    return this.positions.byteLength * 2 + this.mask.byteLength + this.labels.byteLength + this.index.byteLength * 2 +
      this.adjacency.start.byteLength + this.triangleCount * 8
  }

  updateBounds() {
    const g = this.geometry
    g.boundingBox = this.bvh.getBoundingBox(g.boundingBox ?? new Box3())
    g.boundingSphere = g.boundingBox.getBoundingSphere(g.boundingSphere ?? new Sphere())
  }

  markDirty(vertex: number) { this.dirty[(vertex / BLOCK) | 0] = 1 }

  /** Send only the changed blocks to the GPU. */
  upload(which: 'shape' | 'mask' | 'label') {
    const names = which === 'mask' ? ['gcMask'] : which === 'label' ? ['gcLabel'] : ['position', 'normal']
    const n = this.vertexCount
    for (let b = 0; b < this.dirty.length; b++) {
      if (!this.dirty[b]) continue
      const from = b
      while (b < this.dirty.length && this.dirty[b]) this.dirty[b++] = 0
      const start = from * BLOCK, count = Math.min(n, b * BLOCK) - start
      for (const name of names) {
        const a = name === 'gcLabel' ? this.labelColors : this.geometry.getAttribute(name) as BufferAttribute
        a.addUpdateRange(start * a.itemSize, count * a.itemSize)
        a.needsUpdate = true
      }
    }
    if (which === 'label') this.labelVersion++
    if (which === 'shape') this.shapeVersion++
    this.version++
  }

  /** Colour the mesh by other codes than its labels, such as a fit map. Null goes back to the labels. */
  showMap(codes: Uint8Array | null) {
    const g = this.geometry
    if (!codes && !this.map) return
    if (codes) {
      this.map ??= new BufferAttribute(new Uint8Array(this.vertexCount), 1).setUsage(DynamicDrawUsage)
      ;(this.map.array as Uint8Array).set(codes)
      this.map.needsUpdate = true
    }
    // both stay on the geometry, so that disposing it frees both
    g.setAttribute('gcLabel', codes ? this.map! : this.labelColors)
    g.setAttribute('gcSpare', codes ? this.labelColors : this.map!)
  }

  uploadAll() {
    this.dirty.fill(1)
    this.upload('shape')
    this.dirty.fill(1)
    this.upload('mask')
    this.dirty.fill(1)
    this.upload('label')
  }

  dispose() { this.geometry.dispose() }

  /** Synchronous construction, for tests and very small meshes. */
  static fromArrays(positions: Float32Array, index: Uint32Array, mask?: Float32Array, labels?: Uint8Array) {
    const p = prepare(positions, index, (pos, idx) => {
      const g = new BufferGeometry()
      g.setAttribute('position', new BufferAttribute(pos, 3))
      g.setIndex(new BufferAttribute(idx, 1))
      return MeshBVH.serialize(new MeshBVH(g), { cloneBuffers: false })
    })
    return new MeshData(positions, index, p, mask, labels)
  }

  /**
   * New mesh with an affine map applied to every vertex. The connectivity is
   * shared with this mesh. Not for mirroring: that has to flip the triangles.
   */
  transformed(m: Matrix4): MeshData {
    const p = applyMatrix(m, this.positions)
    const bvh = MeshBVH.serialize(this.bvh) // cloned, then fitted to the new positions
    const out = new MeshData(p, this.index, {
      normals: computeNormals(p, this.index), adjacency: this.adjacency, border: this.border, bvh,
    }, this.mask.slice(), this.labels.slice())
    out.bvh.refit()
    out.updateBounds()
    return out
  }
}

export function applyMatrix(m: Matrix4, p: Float32Array): Float32Array {
  const e = m.elements
  const out = new Float32Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2]
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
  }
  return out
}

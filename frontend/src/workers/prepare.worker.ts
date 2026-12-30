/** Builds everything a mesh needs for display and sculpting, off the main thread. */
import { BufferAttribute, BufferGeometry } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { prepare } from '../core/prepare'

self.onmessage = (e: MessageEvent<{ id: number; positions: Float32Array<ArrayBuffer>; index: Uint32Array<ArrayBuffer> }>) => {
  const { id, positions, index } = e.data
  try {
    const r = prepare(positions, index, (p, i) => {
      const g = new BufferGeometry()
      g.setAttribute('position', new BufferAttribute(p, 3))
      g.setIndex(new BufferAttribute(i, 1))
      return MeshBVH.serialize(new MeshBVH(g), { cloneBuffers: false })
    })
    const move = [positions.buffer, index.buffer, r.normals.buffer, r.adjacency.start.buffer, r.adjacency.list.buffer,
      r.border.buffer, ...r.bvh.roots]
    self.postMessage({ id, positions, index, ...r }, { transfer: [...new Set(move)] as Transferable[] })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}

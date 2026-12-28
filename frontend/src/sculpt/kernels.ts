import type { MeshData } from '../core/meshData'
import { SculptKernel } from './kernel'

const kernels = new WeakMap<MeshData, SculptKernel>()

/** One kernel per mesh; freed together with the mesh. */
export function kernelFor(mesh: MeshData): SculptKernel {
  let k = kernels.get(mesh)
  if (!k) kernels.set(mesh, (k = new SculptKernel(mesh)))
  return k
}

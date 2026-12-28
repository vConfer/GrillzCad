import type { SerializedBVH } from 'three-mesh-bvh'
import { buildAdjacency, computeNormals, findBorder, type Adjacency } from './topology'

export interface Prepared {
  normals: Float32Array
  adjacency: Adjacency
  border: Uint8Array
  bvh: SerializedBVH
}

/** The BVH build reorders the triangles in `index`, so it must come before the adjacency. */
export function prepare(
  positions: Float32Array, index: Uint32Array,
  buildBvh: (p: Float32Array, i: Uint32Array) => SerializedBVH,
): Prepared {
  const bvh = buildBvh(positions, index)
  const n = positions.length / 3
  const adjacency = buildAdjacency(index, n)
  return { normals: computeNormals(positions, index), adjacency, border: findBorder(index, adjacency, n), bvh }
}

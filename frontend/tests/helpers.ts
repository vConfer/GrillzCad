import { IcosahedronGeometry, PlaneGeometry, type BufferGeometry } from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { MeshData } from '../src/core/meshData'

function indexed(g: BufferGeometry) {
  g.deleteAttribute('normal')
  g.deleteAttribute('uv')
  const m = mergeVertices(g, 1e-5)
  return MeshData.fromArrays(new Float32Array(m.getAttribute('position').array), new Uint32Array(m.index!.array))
}
export const sphere = (radius = 5, detail = 40) => indexed(new IcosahedronGeometry(radius, detail))
export const plane = (size = 10, n = 100) => indexed(new PlaneGeometry(size, size, n, n))

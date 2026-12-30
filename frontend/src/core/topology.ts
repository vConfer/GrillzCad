/** Plain functions on typed arrays. Used by the worker, the sculpt kernel and the tests. */

export interface Adjacency {
  /** faces around vertex v are list[start[v]] .. list[start[v + 1] - 1] */
  start: Uint32Array
  list: Uint32Array
}

export function buildAdjacency(index: Uint32Array, vertexCount: number): Adjacency {
  const start = new Uint32Array(vertexCount + 1)
  for (let i = 0; i < index.length; i++) start[index[i] + 1]++
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v]
  const fill = start.slice(0, vertexCount)
  const list = new Uint32Array(index.length)
  for (let i = 0; i < index.length; i++) list[fill[index[i]]++] = (i / 3) | 0
  return { start, list }
}

/** 1 for vertices on an open edge. */
export function findBorder(index: Uint32Array, adj: Adjacency, vertexCount: number): Uint8Array {
  const border = new Uint8Array(vertexCount)
  const near: number[] = []
  for (let v = 0; v < vertexCount; v++) {
    near.length = 0
    for (let k = adj.start[v]; k < adj.start[v + 1]; k++) {
      const f = adj.list[k] * 3
      for (let c = 0; c < 3; c++) if (index[f + c] !== v) near.push(index[f + c])
    }
    near.sort((a, b) => a - b)
    for (let i = 0; i < near.length;) {
      let j = i
      while (j < near.length && near[j] === near[i]) j++
      if (j - i === 1) { border[v] = 1; break }
      i = j
    }
  }
  return border
}

/** Area-weighted vertex normals. */
export function computeNormals(p: Float32Array, index: Uint32Array, out = new Float32Array(p.length)): Float32Array {
  out.fill(0)
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1
    out[i] /= l; out[i + 1] /= l; out[i + 2] /= l
  }
  return out
}

/** Signed volume (exact for closed meshes) and area in the units of the positions. */
export function measure(p: Float32Array, index: Uint32Array): { volume: number; area: number } {
  let volume = 0, area = 0
  const ox = p[0], oy = p[1], oz = p[2] // a nearby reference point keeps the sum accurate
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    area += Math.hypot(nx, ny, nz) / 2
    volume += (ax * nx + ay * ny + az * nz) / 6
  }
  return { volume, area }
}

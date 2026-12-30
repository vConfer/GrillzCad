/** Binary container shared with the backend. Format description: backend/protocol.py. */

export type TypedArray = Float32Array | Float64Array | Uint32Array | Int32Array | Uint8Array
export type Arrays = Record<string, TypedArray>

const CODES = { f4: Float32Array, f8: Float64Array, u4: Uint32Array, i4: Int32Array, u1: Uint8Array } as const
type Code = keyof typeof CODES

interface Entry { name: string; dtype: Code; shape: number[]; offset: number }

const pad = (n: number) => (8 - (n % 8)) % 8
const codeOf = (a: TypedArray) => (Object.keys(CODES) as Code[]).find((k) => a instanceof CODES[k])!

/** Arrays whose name starts with v or f followed by a number are sent as N x 3. */
const shapeOf = (name: string, a: TypedArray) => (/^[vf]\d+$/.test(name) ? [a.length / 3, 3] : [a.length])

export function pack(meta: unknown, arrays: Arrays = {}): Uint8Array<ArrayBuffer> {
  const entries: Entry[] = []
  let offset = 0
  for (const [name, a] of Object.entries(arrays)) {
    entries.push({ name, dtype: codeOf(a), shape: shapeOf(name, a), offset })
    offset += a.byteLength + pad(a.byteLength)
  }
  const header = new TextEncoder().encode(JSON.stringify({ meta, arrays: entries }))
  const start = 8 + header.length + pad(8 + header.length)
  const out = new Uint8Array(start + offset)
  out.set([71, 67, 65, 68]) // "GCAD"
  new DataView(out.buffer).setUint32(4, header.length, true)
  out.set(header, 8)
  Object.values(arrays).forEach((a, i) =>
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), start + entries[i].offset))
  return out
}

export function unpack<M = Record<string, unknown>>(buffer: ArrayBuffer): { meta: M; arrays: Arrays } {
  const bytes = new Uint8Array(buffer)
  if (bytes.length < 8 || bytes[0] !== 71 || bytes[1] !== 67 || bytes[2] !== 65 || bytes[3] !== 68) {
    throw new Error('This is not a Grand Couer CAD file.')
  }
  const length = new DataView(buffer).getUint32(4, true)
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as { meta: M; arrays: Entry[] }
  const start = 8 + length + pad(8 + length)
  const arrays: Arrays = {}
  for (const e of header.arrays) {
    const count = e.shape.reduce((a, b) => a * b, 1)
    // copied, so that each array owns its memory and can be freed or transferred on its own
    arrays[e.name] = new CODES[e.dtype](buffer, start + e.offset, count).slice()
  }
  return { meta: header.meta, arrays }
}

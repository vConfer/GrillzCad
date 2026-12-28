import { MeshData } from './meshData'
import type { Prepared } from './prepare'

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, { resolve: (m: MeshData) => void; reject: (e: Error) => void; mask?: Float32Array; labels?: Uint8Array }>()

type Reply = { id: number; error?: string; positions: Float32Array; index: Uint32Array } & Prepared

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('../workers/prepare.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<Reply>) => {
    const w = waiting.get(e.data.id)!
    waiting.delete(e.data.id)
    if (e.data.error) w.reject(new Error(e.data.error))
    else w.resolve(new MeshData(e.data.positions, e.data.index, e.data, w.mask, w.labels))
  }
  worker.onerror = (e) => {
    for (const w of waiting.values()) w.reject(new Error(e.message || 'The mesh worker failed'))
    waiting.clear()
    worker = null
  }
  return worker
}

/** Prepare a mesh in the worker. The arrays are moved, not copied: do not use them afterwards. */
export function createMesh(positions: Float32Array, index: Uint32Array, mask?: Float32Array, labels?: Uint8Array): Promise<MeshData> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject, mask, labels })
    getWorker().postMessage({ id, positions, index }, [positions.buffer, index.buffer])
  })
}

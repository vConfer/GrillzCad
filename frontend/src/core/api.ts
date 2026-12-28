import { pack, unpack, type Arrays } from './protocol'

export interface MeshReport {
  vertices: number; triangles: number; watertight: boolean; holes: number; largest_hole_mm: number
  boundary_edges: number; nonmanifold_edges: number; flipped_edges: number; degenerate_faces: number
  components: number; size: number[]; min: number[]; max: number[]; area: number; volume: number | null
  inside_out: boolean; name?: string; merged_vertices?: number
}
export interface ExportReport extends MeshReport { problems: string[]; warnings: string[]; self_intersecting_faces: number }

interface JobStatus {
  id: string; status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  progress: number; message: string; error: string | null; hint: string | null; object_index: number | null
}

/** An operation the backend refused, with a reason for the user and possibly a suggested fix. */
export class OpError extends Error {
  constructor(message: string, readonly hint: string | null = null, readonly objectIndex: number | null = null) { super(message) }
}
export class Cancelled extends Error {}

async function call(url: string, init?: RequestInit): Promise<Response> {
  let r: Response
  try {
    r = await fetch(url, init)
  } catch {
    throw new OpError('The geometry backend is not answering. Check that the Grand Couer CAD window is still running.')
  }
  if (!r.ok) {
    const detail = await r.json().then((j) => j.detail, () => null)
    throw new OpError(typeof detail === 'string' ? detail : `The backend answered with error ${r.status}.`)
  }
  return r
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runOp<M>(op: string, meta: unknown, arrays: Arrays, o: {
  onProgress?: (fraction: number, message: string) => void; signal?: AbortSignal
} = {}): Promise<{ meta: M; arrays: Arrays }> {
  let job: JobStatus = await (await call(`/api/jobs/${op}`, { method: 'POST', body: pack(meta, arrays) })).json()
  let wait = 15, cancelSent = false
  while (job.status === 'queued' || job.status === 'running') {
    if (o.signal?.aborted && !cancelSent) {
      cancelSent = true
      await call(`/api/jobs/${job.id}`, { method: 'DELETE' })
    }
    await sleep(wait)
    wait = Math.min(200, wait * 1.4)
    job = await (await call(`/api/jobs/${job.id}`)).json()
    o.onProgress?.(job.progress, job.message)
  }
  if (job.status === 'cancelled' || o.signal?.aborted) throw new Cancelled()
  if (job.status === 'error') throw new OpError(job.error ?? 'The operation failed.', job.hint, job.object_index)
  return unpack<M>(await (await call(`/api/jobs/${job.id}/result`)).arrayBuffer())
}

export interface ProjectInfo { name: string; modified: number; bytes: number }
export interface AutosaveInfo { project: string | null; objects: number; modified: number; age_s: number }
const project = (name: string) => `/api/projects/${encodeURIComponent(name)}`

export const api = {
  projects: async (): Promise<{ projects: ProjectInfo[]; autosave: AutosaveInfo | null }> => (await call('/api/projects')).json(),
  load: async (name: string) => (await call(project(name))).arrayBuffer(),
  save: async (name: string, data: Uint8Array<ArrayBuffer>, overwrite: boolean) =>
    (await call(`${project(name)}?overwrite=${overwrite}`, { method: 'PUT', body: data })).json() as Promise<{ path: string }>,
  remove: (name: string) => call(project(name), { method: 'DELETE' }),
  fonts: async (): Promise<{ id: string; name: string; source: 'bundled' | 'own' | 'system' }[]> => (await (await call('/api/fonts')).json()).fonts,
  addFont: async (name: string, data: ArrayBuffer): Promise<{ id: string; name: string }> =>
    (await call(`/api/fonts/${encodeURIComponent(name)}`, { method: 'PUT', body: data })).json(),
  loadAutosave: async () => (await call('/api/autosave')).arrayBuffer(),
  saveAutosave: (data: Uint8Array<ArrayBuffer>) => call('/api/autosave', { method: 'PUT', body: data }),
  dropAutosave: () => call('/api/autosave', { method: 'DELETE' }),
}

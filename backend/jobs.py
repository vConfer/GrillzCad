"""
Background geometry jobs.

Operations run in one separate worker process, so the web server stays
responsive, progress can be reported, and Cancel really stops the work: the
worker is terminated and a new one is started. Manifold, SciPy and friends
cannot be interrupted from Python in any other way.
"""
import multiprocessing as mp
import queue
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field

from backend import protocol

KEEP_FINISHED_S = 600


@dataclass
class Job:
    op: str
    payload: bytes | None
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = "queued"          # queued | running | done | error | cancelled
    progress: float = 0.0
    message: str = "Waiting"
    error: str | None = None
    hint: str | None = None         # machine-readable suggestion, e.g. "repair"
    object_index: int | None = None
    result: bytes | None = None
    finished_at: float | None = None
    cancel: threading.Event = field(default_factory=threading.Event)

    def public(self):
        return {k: getattr(self, k) for k in
                ("id", "op", "status", "progress", "message", "error", "hint", "object_index")}


class JobContext:
    """Handed to every operation for progress reports."""

    def __init__(self, conn=None):
        self._conn, self._last = conn, 0.0

    def progress(self, fraction, message=""):
        now = time.monotonic()
        if self._conn is not None and (now - self._last > 0.05 or fraction >= 1):
            self._last = now
            self._conn.send(("progress", float(fraction), message))


def worker_main(conn):
    from backend.ops import GeometryError, run_op
    conn.send(("ready",))
    while True:
        try:
            op, payload = conn.recv()
        except (EOFError, OSError, KeyboardInterrupt):
            return
        try:
            meta, arrays = protocol.unpack(payload)
            out_meta, out_arrays = run_op(op, JobContext(conn), meta, arrays)
            conn.send(("done", protocol.pack(out_meta, out_arrays)))
        except (GeometryError, protocol.ProtocolError) as e:
            conn.send(("error", str(e), getattr(e, "hint", None), getattr(e, "object_index", None)))
        except MemoryError:
            conn.send(("error", "Not enough memory for this operation. Try a larger voxel size or "
                                "reduce the polygon count first.", None, None))
        except KeyboardInterrupt:
            return
        except Exception as e:
            traceback.print_exc()
            conn.send(("error", f"Unexpected {type(e).__name__}: {e}", None, None))


class JobManager:
    def __init__(self):
        self._ctx = mp.get_context("spawn")
        self._queue: queue.Queue[Job | None] = queue.Queue()
        self.jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._proc = self._conn = None
        self._stopping = False
        self._thread = threading.Thread(target=self._loop, daemon=True, name="gcad-jobs")
        self._thread.start()

    # ---- public ------------------------------------------------------
    def submit(self, op, payload: bytes) -> Job:
        job = Job(op, payload)
        with self._lock:
            old = [j.id for j in self.jobs.values()
                   if j.finished_at and time.monotonic() - j.finished_at > KEEP_FINISHED_S]
            for i in old:
                del self.jobs[i]
            self.jobs[job.id] = job
        self._queue.put(job)
        return job

    def cancel(self, job_id):
        self.jobs[job_id].cancel.set()

    def take_result(self, job_id) -> bytes:
        """Return the result once and free the memory."""
        with self._lock:
            return self.jobs.pop(job_id).result

    def shutdown(self):
        self._stopping = True
        for j in list(self.jobs.values()):
            j.cancel.set()
        self._queue.put(None)
        self._thread.join(timeout=5)
        self._kill()

    # ---- worker handling ---------------------------------------------
    def _start(self):
        parent, child = self._ctx.Pipe()
        self._proc = self._ctx.Process(target=worker_main, args=(child,), daemon=True, name="gcad-worker")
        self._proc.start()
        child.close()
        self._conn = parent

    def _kill(self):
        if self._proc is not None:
            self._proc.terminate()
            self._proc.join(timeout=5)
            self._conn.close()
        self._proc = self._conn = None

    def _finish(self, job, status, **kw):
        for k, v in kw.items():
            setattr(job, k, v)
        job.payload = None
        job.finished_at = time.monotonic()
        job.status = status  # last, so a poller never sees "done" without a result

    def _loop(self):
        self._start()  # warm up: the geometry imports take a second or two
        while True:
            job = self._queue.get()
            if job is None or self._stopping:
                return
            if job.cancel.is_set():
                self._finish(job, "cancelled", message="Cancelled")
                continue
            try:
                self._run(job)
            except (EOFError, OSError):
                self._kill()
                self._finish(job, "error", message="Failed",
                             error="The geometry process stopped unexpectedly, most likely because it ran "
                                   "out of memory. Your model is unchanged.")
            if self._proc is None and not self._stopping:
                self._start()

    def _run(self, job):
        job.status, job.message = "running", "Starting"
        self._conn.send((job.op, job.payload))
        while True:
            if job.cancel.is_set():
                self._kill()
                return self._finish(job, "cancelled", message="Cancelled")
            if not self._conn.poll(0.05):
                continue
            msg = self._conn.recv()
            if msg[0] == "progress":
                job.progress, job.message = msg[1], msg[2]
            elif msg[0] == "done":
                return self._finish(job, "done", progress=1.0, message="Done", result=msg[1])
            elif msg[0] == "error":
                return self._finish(job, "error", message="Failed",
                                    error=msg[1], hint=msg[2], object_index=msg[3])

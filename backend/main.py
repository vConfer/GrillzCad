"""FastAPI application: job API, project storage, and the built frontend."""
import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from backend import __version__, protocol
from backend.fonts import FontError, FontStore
from backend.jobs import JobManager
from backend.ops import OP_NAMES
from backend.projects import ProjectError, ProjectStore

DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
BINARY = "application/octet-stream"


def create_app(data_dir=None, extra_origins=(), dist: Path = DIST, watch=None) -> FastAPI:
    """watch: a desktop.Watch that is told when pages open and close."""
    @asynccontextmanager
    async def lifespan(app):
        app.state.jobs = JobManager()
        yield
        app.state.jobs.shutdown()

    app = FastAPI(title="Grand Couer CAD", version=__version__, lifespan=lifespan)
    store = ProjectStore(data_dir)
    os.environ["GCAD_DATA_DIR"] = str(store.root)      # the worker process looks for the user's fonts there
    fonts = FontStore(store.root)

    # The server is only for this computer. The Host check stops DNS rebinding and
    # the Origin check stops other web pages from posting to it.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])

    @app.middleware("http")
    async def same_origin(request: Request, call_next):
        origin = request.headers.get("origin")
        if origin and origin not in extra_origins and origin != f"http://{request.headers.get('host')}":
            return JSONResponse({"detail": "Requests from other sites are not allowed"}, 403)
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(ProjectError)
    async def bad_project(_, e):
        return JSONResponse({"detail": str(e)}, 400)

    @app.exception_handler(FontError)
    async def bad_font(_, e):
        return JSONResponse({"detail": str(e)}, 400)

    @app.exception_handler(protocol.ProtocolError)
    async def bad_block(_, e):
        return JSONResponse({"detail": str(e)}, 400)

    @app.get("/api/health")
    def health():
        return {"app": "Grand Couer CAD", "version": __version__, "ops": OP_NAMES,
                "data_dir": str(store.root)}

    @app.get("/api/window")
    async def window():
        """Stays open as long as the page does, so that the desktop program knows when to end."""
        async def beat():
            if watch:
                watch.change(1)
            try:
                while True:
                    yield ": here\n\n"
                    await asyncio.sleep(5)
            finally:
                if watch:
                    watch.change(-1)
        return StreamingResponse(beat(), media_type="text/event-stream")

    # ---- jobs --------------------------------------------------------
    def job_or_404(job_id):
        job = app.state.jobs.jobs.get(job_id)
        if job is None:
            raise HTTPException(404, "Unknown job")
        return job

    @app.post("/api/jobs/{op}")
    async def start(op: str, request: Request):
        if op not in OP_NAMES:
            raise HTTPException(404, f"Unknown operation '{op}'")
        return app.state.jobs.submit(op, await request.body()).public()

    @app.get("/api/jobs/{job_id}")
    def status(job_id: str):
        return job_or_404(job_id).public()

    @app.get("/api/jobs/{job_id}/result")
    def result(job_id: str):
        if job_or_404(job_id).status != "done":
            raise HTTPException(409, "The job has no result")
        return Response(app.state.jobs.take_result(job_id), media_type=BINARY)

    @app.delete("/api/jobs/{job_id}")
    def cancel(job_id: str):
        job_or_404(job_id)
        app.state.jobs.cancel(job_id)
        return {"ok": True}

    # ---- projects ----------------------------------------------------
    @app.get("/api/projects")
    def projects():
        return {"projects": store.list(), "autosave": store.autosave_info()}

    @app.get("/api/projects/{name}")
    def load(name: str):
        try:
            return Response(store.load(name), media_type=BINARY)
        except FileNotFoundError:
            raise HTTPException(404, f"No project called '{name}'")

    @app.put("/api/projects/{name}")
    async def save(name: str, request: Request, overwrite: bool = True):
        if not overwrite and store.exists(name):
            raise HTTPException(409, f"A project called '{name}' already exists")
        data = await request.body()
        await run_in_threadpool(store.save, name, data)
        return {"ok": True, "path": str(store.projects / f"{name.strip()}.gcad")}

    @app.delete("/api/projects/{name}")
    def delete(name: str):
        try:
            store.delete(name)
        except FileNotFoundError:
            raise HTTPException(404, f"No project called '{name}'")
        return {"ok": True}

    @app.get("/api/autosave")
    def get_autosave():
        if not store.autosave_path.exists():
            raise HTTPException(404, "No autosave")
        return Response(store.autosave_path.read_bytes(), media_type=BINARY)

    @app.put("/api/autosave")
    async def put_autosave(request: Request):
        data = await request.body()
        await run_in_threadpool(store.save_autosave, data)
        return {"ok": True}

    @app.delete("/api/autosave")
    def drop_autosave():
        store.clear_autosave()
        return {"ok": True}

    # ---- fonts -------------------------------------------------------
    @app.get("/api/fonts")
    def list_fonts():
        return {"fonts": fonts.list()}

    @app.put("/api/fonts/{name}")
    async def add_font(name: str, request: Request):
        data = await request.body()
        return await run_in_threadpool(fonts.add, name, data)

    # ---- interface ---------------------------------------------------
    if (dist / "index.html").exists():
        app.mount("/", StaticFiles(directory=dist, html=True))
    else:
        @app.get("/", response_class=HTMLResponse)
        def not_built():
            return ("<h1>Grand Couer CAD</h1><p>The interface has not been built yet. In the project folder run "
                    "<code>cd frontend; npm install; npm run build</code> and restart.</p>")
    return app

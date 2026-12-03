"""
Local web server for the interactive stone editor.

The heavy geometry (grill body, final booleans) runs here in Python; the
browser page (editor/static/editor.html) shows the grill in 3D and edits the
stone list. Only binds to 127.0.0.1.
"""
import json
import threading
import time
import traceback
from dataclasses import asdict, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import trimesh
from scipy.spatial import cKDTree

from engine.pave_layout import smoothed_normal
from engine.setting_engine import (
    SettingParams, prepare_body, auto_layout, check_culets, complete_stone, finish, export_result,
)

STATIC = Path(__file__).parent / "static"
EDITABLE = {
    "style", "stone_diameter", "gap", "edge_margin", "prong_diameter", "prong_height",
    "bezel_wall", "girdle_depth",
}


def _glb(meshes):
    scene = trimesh.Scene()
    for name, mesh in meshes:
        if mesh is not None and len(mesh.faces):
            scene.add_geometry(mesh, node_name=name, geom_name=name)
    return scene.export(file_type="glb")


def _decimate(mesh, max_faces=150_000):
    if len(mesh.faces) <= max_faces:
        return mesh
    try:
        return mesh.simplify_quadric_decimation(face_count=max_faces)
    except Exception:
        return mesh


class EditorSession:
    def __init__(self, teeth, params: SettingParams, output_dir):
        self.teeth = teeth
        self.params = params
        self.output = Path(output_dir)
        self.lock = threading.Lock()
        self.status = "Building the grill body…"
        self.body = None
        self.stones = []
        self.result = None
        self.result_glb = None
        self.error = None

    # ---- setup -------------------------------------------------------
    def build_body(self):
        try:
            t0 = time.time()
            self.body = prepare_body(self.teeth, self.params)
            surface = self.body.design if self.body.design is not None else self.body.grill
            self.surface = surface
            self.vtree = cKDTree(surface.vertices)
            self.body_glb = _glb([("metal", _decimate(self.body.grill)),
                                  ("teeth", _decimate(self.teeth, 120_000))])
            self.status = "Laying out stones…"
            self.stones, _ = auto_layout(self.body, self.teeth, self.params)
            self.status = "ready"
            print(f"Grill body ready in {time.time() - t0:.0f} s, {len(self.stones)} stones placed.")
        except Exception as e:  # shown in the page
            traceback.print_exc()
            self.error = str(e)
            self.status = "error"

    # ---- api ---------------------------------------------------------
    def state(self):
        up = self.params.trim_axis or [0, 0, 1]
        return {
            "status": self.status,
            "error": self.error,
            "params": asdict(self.params),
            "view": self.body.direction.tolist() if self.body is not None else self.params.view_direction,
            "up": up,
            "stones": self.stones,
            "report": self.result.report if self.result is not None else None,
        }

    def snap(self, stones):
        """Project stones onto the full-resolution front surface, smooth their normals."""
        out = []
        if not stones:
            return out
        pts = np.array([s["surface_point"] for s in stones], float)
        closest, _, _ = self.surface.nearest.on_surface(pts)
        for s, p in zip(stones, closest):
            d = float(s.get("diameter", self.params.stone_diameter))
            n = smoothed_normal(self.surface, self.vtree, p, d / 2)
            out.append(complete_stone({"surface_point": p.tolist(), "normal": n.tolist(), "diameter": d},
                                      self.params))
        return out

    def auto(self, opts):
        with self.lock:
            self.params = replace(self.params, **{k: v for k, v in opts.items() if k in EDITABLE})
            self.stones, dropped = auto_layout(self.body, self.teeth, self.params)
            return {"stones": self.stones, "dropped": dropped}

    def build(self, stones, opts):
        with self.lock:
            self.params = replace(self.params, **{k: v for k, v in opts.items() if k in EDITABLE})
            snapped = self.snap(stones)
            kept, dropped = check_culets(snapped, self.teeth, self.params)
            self.stones = kept
            t0 = time.time()
            self.result = finish(self.body, self.teeth, kept, self.params, dropped)
            export_result(self.result, self.output)
            with open(self.output / "editor_stones.json", "w", encoding="utf-8") as f:
                json.dump({"stones": kept, "params": asdict(self.params)}, f, indent=2)
            self.result_glb = _glb([("metal", _decimate(self.result.grill)),
                                    ("stones", self.result.stones_mesh)])
            report = dict(self.result.report)
            report["build_seconds"] = round(time.time() - t0, 1)
            report["output_dir"] = str(self.output.resolve())
            return {"report": report, "stones": kept}


def make_handler(session: EditorSession):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send(self, code, body, ctype="application/json"):
            if isinstance(body, (dict, list)):
                body = json.dumps(body).encode()
            elif isinstance(body, str):
                body = body.encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?")[0]
            if path in ("/", "/index.html"):
                return self._send(200, (STATIC / "editor.html").read_bytes(), "text/html; charset=utf-8")
            if path == "/api/state":
                return self._send(200, session.state())
            if path == "/api/body.glb":
                if session.body is None:
                    return self._send(503, {"error": "not ready"})
                return self._send(200, session.body_glb, "model/gltf-binary")
            if path == "/api/result.glb":
                if session.result_glb is None:
                    return self._send(404, {"error": "no build yet"})
                return self._send(200, session.result_glb, "model/gltf-binary")
            if path.startswith("/files/"):
                name = Path(path[len("/files/"):]).name
                f = session.output / name
                if name and f.exists():
                    ctype = "model/stl" if name.endswith(".stl") else "application/json"
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Disposition", f'attachment; filename="{name}"')
                    data = f.read_bytes()
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
            return self._send(404, {"error": "not found"})

        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            try:
                data = json.loads(self.rfile.read(length) or b"{}")
            except json.JSONDecodeError:
                return self._send(400, {"error": "bad json"})
            try:
                if self.path == "/api/auto":
                    return self._send(200, session.auto(data.get("params", {})))
                if self.path == "/api/build":
                    return self._send(200, session.build(data.get("stones", []), data.get("params", {})))
                if self.path == "/api/snap":
                    return self._send(200, {"stones": session.snap(data.get("stones", []))})
            except Exception as e:
                traceback.print_exc()
                return self._send(500, {"error": str(e)})
            return self._send(404, {"error": "not found"})

    return Handler


def serve(session: EditorSession, port=8765, open_browser=True):
    threading.Thread(target=session.build_body, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(session))
    url = f"http://127.0.0.1:{port}/"
    print(f"GrillzCAD editor running at {url}  (Ctrl+C to stop)")
    if open_browser:
        import webbrowser
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass

"""
Starts the packaged program like a user would and makes a grill with it, from teeth to casting file.
    python packaging/smoke.py dist/GrandCouerCAD/GrandCouerCAD.exe
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from backend import __version__, desktop, protocol  # noqa: E402

URL = f"http://127.0.0.1:{desktop.PORT}/"


def http(path, data=None):
    with urllib.request.urlopen(urllib.request.Request(URL + path, data=data), timeout=60) as r:
        return r.read()


def run(op, meta, arrays=None):
    start = time.time()
    job = json.loads(http(f"api/jobs/{op}", protocol.pack(meta, arrays or {})))
    while job["status"] in ("queued", "running"):
        assert time.time() < start + 240, f"{op} takes too long"
        time.sleep(0.05)
        job = json.loads(http(f"api/jobs/{job['id']}"))
    assert job["status"] == "done", f"{op}: {job['error']}"
    print(f"ok  {op} ({time.time() - start:.1f} s)", flush=True)
    return protocol.unpack(http(f"api/jobs/{job['id']}/result"))


def make_a_grill():
    one = {"objects": [{"name": "Grill"}]}
    _, a = run("sample_arch", {})
    m, s = run("segment", {**one, "params": {"arch": "lower"}}, a)
    scan = {**a, "labels0": s["labels0"]}
    _, g = run("grill_shell", {**one, "params": {"teeth": [t["label"] for t in m["teeth"] if t["fdi"] in (31, 41)], "pitch": 0.2, "thickness": 1.3, "auto_direction": True}}, scan)
    two, with_scan = {"objects": [{"name": "Grill"}, {"name": "Scan"}]}, {"v1": a["v0"], "f1": a["f0"], "labels1": s["labels0"]}
    m, _ = run("fit_check", {**two, "params": {}}, {**g, **with_scan})
    m, x = run("stone_fill", {**two, "params": {"area": "teeth", "diameter": 1.3, "pattern": "pave", "margin": 0.2}}, {**g, **with_scan})
    p = x["stones"].reshape(-1, 6)
    assert len(p) > 20
    stones = np.c_[p, np.full(len(p), 1.3), np.zeros(len(p))].astype(np.float32)
    left = p[p[:, 0] < p[:, 0].mean()]                                    # a letter in the middle of one tooth
    at = left[np.linalg.norm(left[:, :3] - left[:, :3].mean(axis=0), axis=1).argmin()]
    text = dict(kind="text", text="G", font="bundled:Anton.ttf", size=1, height=0.2, raised=False, p=at[:3].tolist(), n=at[3:].tolist())
    m, cut = run("set_jewelry", {**one, "params": {"items": [text]}}, {**g, "stones": stones})
    assert m["report"]["watertight"] and m["report"]["pieces"] == 1
    m, _ = run("casting_check", {**one, "params": {"up": [0, 1, 0]}}, cut)
    before = m["volume"]
    m, wax = run("compensate", {**one, "params": {"cast": 1.8}}, cut)
    assert abs(m["volume"] / before - (1 / 0.982) ** 3) < 1e-3
    m, out = run("export", {"format": "stl", "objects": [{"name": "Grill"}]}, {k: wax[k] for k in ("v0", "f0")})
    assert m["ok"] and len(out["file"]) > 100_000


def main(exe):
    assert not desktop.running_at(desktop.PORT), "The program is running already"
    home = Path(tempfile.mkdtemp())
    env = {**os.environ, "GCAD_DATA_DIR": str(home / "projects"), "LOCALAPPDATA": str(home), "XDG_STATE_HOME": str(home)}
    log = home / "GrandCouerCAD" / "log.txt"
    p = subprocess.Popen([exe], env=env)
    try:
        start = time.time()
        while not (log.exists() and "The window is open" in log.read_text("utf-8")):
            assert p.poll() is None and time.time() < start + 120, "No window opened"
            time.sleep(0.2)
        assert json.loads(http("api/health"))["version"] == __version__ and b"Grand Couer" in http("")
        print(f"ok  the window opened after {time.time() - start:.1f} s", flush=True)
        make_a_grill()
        # close the window; the program has to end by itself
        window = int(log.read_text("utf-8").split("Window process ")[1].split()[0])
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(window), "/T", "/F"], check=True)
        else:
            os.kill(window, signal.SIGTERM)
        assert p.wait(60) == 0
        print("ok  the program ends with its window", flush=True)
    except BaseException:
        print(log.read_text("utf-8") if log.exists() else "no log")
        raise
    finally:
        if p.poll() is None:
            p.kill()
        shutil.rmtree(home, ignore_errors=True)


if __name__ == "__main__":
    main(sys.argv[1])

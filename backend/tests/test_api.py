"""The HTTP API with a real worker process."""
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend import protocol
from backend.geometry import solid
from backend.main import create_app


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    with TestClient(create_app(tmp_path_factory.mktemp("data"))) as c:
        yield c


def run(client, op, meta, arrays=None, timeout=60):
    job = client.post(f"/api/jobs/{op}", content=protocol.pack(meta, arrays or {})).json()
    end = time.time() + timeout
    while job["status"] in ("queued", "running"):
        assert time.time() < end
        time.sleep(0.02)
        job = client.get(f"/api/jobs/{job['id']}").json()
    if job["status"] != "done":
        return job, None
    return protocol.unpack(client.get(f"/api/jobs/{job['id']}/result").content)


def shape(client, **p):
    _, a = run(client, "primitive", {"params": p})
    return a


def matrix(x=0, y=0, z=0):
    m = np.eye(4)
    m[:3, 3] = x, y, z
    return m.T.ravel().tolist()


def test_protocol_roundtrip():
    a = {"x": np.arange(5, dtype=np.float32), "y": np.arange(6, dtype=np.uint32).reshape(2, 3),
         "z": np.array([1, 2, 3], np.uint8), "empty": np.zeros((0, 3), np.float32)}
    meta, b = protocol.unpack(protocol.pack({"name": "Å"}, a))
    assert meta == {"name": "Å"} and all(np.array_equal(a[k], b[k]) and a[k].shape == b[k].shape for k in a)
    for bad in (b"", b"GCAD", b"nope" * 9, protocol.pack({}, a)[:-20]):
        with pytest.raises(protocol.ProtocolError):
            protocol.unpack(bad)


def test_boolean_respects_transforms(client):
    c = shape(client, kind="cube", width=10, height=10, depth=10)
    arrays = {"v0": c["v0"], "f0": c["f0"], "v1": c["v0"], "f1": c["f0"]}
    meta = {"objects": [{"name": "A", "matrix": matrix(100)}, {"name": "B", "matrix": matrix(105, 5, 5)}],
            "params": {"kind": "subtract"}}
    m, a = run(client, "boolean", meta, arrays)
    assert m["reports"][0]["volume"] == pytest.approx(875) and m["reports"][0]["watertight"]
    assert a["v0"].min() == pytest.approx(-5)   # still in A's own coordinates
    meta["params"]["kind"] = "split"
    m, _ = run(client, "boolean", meta, arrays)
    assert [r["volume"] for r in m["reports"]] == pytest.approx([875, 125])


def test_boolean_failures_are_explained(client):
    c = shape(client, kind="cube")
    arrays = {"v0": c["v0"], "f0": c["f0"], "v1": c["v0"], "f1": c["f0"][1:]}
    job, _ = run(client, "boolean", {"objects": [{"name": "A"}, {"name": "Scan"}]}, arrays)
    assert job["status"] == "error" and "'Scan'" in job["error"] and "hole" in job["error"]
    assert job["hint"] == "repair" and job["object_index"] == 1
    arrays["f1"] = c["f0"]
    meta = {"objects": [{}, {"matrix": matrix(50)}], "params": {"kind": "subtract"}}
    assert "does not touch" in run(client, "boolean", meta, arrays)[0]["error"]


def test_slice_in_world_space(client):
    c = shape(client, kind="cube")
    m, _ = run(client, "slice", {"objects": [{"matrix": matrix(0, 20)}],
                                 "params": {"normal": [0, 1, 0], "offset": 22, "keep": "both"}}, c)
    assert [r["volume"] for r in m["reports"]] == pytest.approx([300, 700], rel=1e-5)


def test_import_scale_and_export_check(client):
    from backend.geometry import meshio
    v, f = solid.from_solid(solid.primitive("sphere", {"diameter": 8}))
    file = np.frombuffer(meshio.write([("s", v, f)], "stl"), np.uint8)
    m, a = run(client, "import", {"ext": "STL"}, {"file": file})
    assert m["parts"][0]["watertight"] and m["parts"][0]["size"] == pytest.approx([8, 8, 8], abs=1e-3)
    e, out = run(client, "export", {"format": "stl", "objects": [{"name": "s", "matrix": matrix(5)}]}, a)
    assert e["ok"] and meshio.read(out["file"].tobytes(), "stl")[0][1][:, 0].max() == pytest.approx(9)
    e, _ = run(client, "export", {"format": "stl", "objects": [{"name": "s"}]}, {"v0": a["v0"], "f0": a["f0"][3:]})
    assert not e["ok"] and "watertight" in e["parts"][0]["problems"][0]


def test_mesh_tools(client):
    s = shape(client, kind="sphere", diameter=8, segments=64)
    one = {"objects": [{"name": "S"}]}
    for op, params in (("voxel_remesh", {"voxel_mm": 0.3}), ("subdivide", {"smooth": True}),
                       ("subdivide", {"smooth": False}), ("decimate", {"target_triangles": 1000}), ("repair", {})):
        m, _ = run(client, op, {**one, "params": params}, s)
        assert m["report"]["watertight"], op
        assert m["report"]["volume"] == pytest.approx(268, rel=0.02), op
    mask = (s["v0"][:, 0] > 2).astype(np.float32)
    m, a = run(client, "refine_masked", {**one, "params": {"edge_mm": 0.1}}, {**s, "mask0": mask})
    assert m["report"]["watertight"] and len(a["mask0"]) == len(a["v0"])


def test_cancel_stops_work_and_worker_recovers(client):
    s = shape(client, kind="sphere", diameter=100, segments=512)
    payload = protocol.pack({"objects": [{}], "params": {"voxel_mm": 0.22}}, s)
    job = client.post("/api/jobs/voxel_remesh", content=payload).json()
    while client.get(f"/api/jobs/{job['id']}").json()["status"] == "queued":
        time.sleep(0.02)
    time.sleep(0.3)
    client.delete(f"/api/jobs/{job['id']}")
    t = time.time()
    while client.get(f"/api/jobs/{job['id']}").json()["status"] == "running":
        assert time.time() - t < 3
        time.sleep(0.02)
    assert client.get(f"/api/jobs/{job['id']}").json()["status"] == "cancelled"
    assert len(shape(client, kind="cube")["f0"]) == 12


def test_projects(client):
    data = protocol.pack({"name": "Front six", "objects": []}, {"v0": np.ones((4, 3), np.float32)})
    assert client.put("/api/projects/Front six", content=data).status_code == 200
    assert client.put("/api/projects/Front six?overwrite=false", content=data).status_code == 409
    assert client.get("/api/projects/Front six").content == data
    assert client.put("/api/projects/broken", content=b"junk").status_code == 400
    for bad in ("CON", "a:b", "..", "%2e%2e%5cx"):
        assert client.put(f"/api/projects/{bad}", content=data).status_code in (400, 404, 405)
    client.put("/api/autosave", content=data)
    listing = client.get("/api/projects").json()
    assert [p["name"] for p in listing["projects"]] == ["Front six"]
    assert listing["autosave"]["project"] == "Front six"
    client.delete("/api/autosave")
    assert client.get("/api/projects").json()["autosave"] is None
    assert client.delete("/api/projects/Front six").status_code == 200


def test_other_sites_are_refused(client):
    assert client.get("/api/health", headers={"origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400
    assert client.get("/api/health").status_code == 200

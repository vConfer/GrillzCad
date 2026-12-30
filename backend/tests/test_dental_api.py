"""Phase 2 operations through the API, the way the interface calls them."""
import numpy as np
import pytest

from backend.tests.test_api import client, matrix, run, shape  # noqa: F401

ONE = {"objects": [{"name": "Thing"}]}


def ring(radius, y, n=24):
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    return np.stack([radius * np.cos(t), np.full(n, y), radius * np.sin(t)], 1).astype(np.float32)


@pytest.fixture(scope="module")
def arch(client):  # noqa: F811
    _, a = run(client, "sample_arch", {})
    m, out = run(client, "segment", {**ONE, "params": {"arch": "lower"}}, a)
    return a, m, out["labels0"]


def test_numbers_follow_the_arch(client, arch):  # noqa: F811
    a, m, labels = arch
    number = {t["label"]: t["fdi"] for t in m["teeth"]}
    assert sorted(number.values()) == [31, 32, 33, 34, 35, 36, 41, 42, 43, 44, 45, 46]
    x = {n: a["v0"][labels == k, 0].mean() for k, n in number.items()}
    assert x[31] > 0 > x[41]                       # lower arch seen from the front: the patient's right is at -X
    up, _ = run(client, "segment", {**ONE, "params": {"arch": "upper"}}, a)
    x = {t["fdi"]: a["v0"][labels == t["label"], 0].mean() for t in up["teeth"]}
    assert len(x) == 12 and x[11] > 0 > x[21]      # an upper arch lies upside down, so the sides swap


def test_shell_through_the_api_respects_placement(client, arch):  # noqa: F811
    a, m, labels = arch
    params = {"teeth": [t["label"] for t in m["teeth"] if t["fdi"] in (31, 41)], "pitch": 0.2, "auto_direction": True}
    r, out = run(client, "grill_shell", {"objects": [{"name": "A", "matrix": matrix(5, 1)}], "params": params},
                 {**a, "labels0": labels}, 120)
    assert r["report"]["pieces"] == 1 and r["report"]["watertight"]
    assert out["v0"][:, 0].mean() == pytest.approx(5, abs=0.5)
    assert set(np.unique(out["labels0"])) == {0, 1, 2}
    bad, _ = run(client, "grill_shell", {**ONE, "params": {"teeth": []}}, {**a, "labels0": labels})
    assert "Select" in bad["error"]
    bad, _ = run(client, "grill_shell", {**ONE, "params": {"teeth": [1]}}, a)
    assert "teeth" in bad["error"]


def test_labels_survive_mesh_operations(client):  # noqa: F811
    s = shape(client, kind="sphere", diameter=10, segments=128)
    top = (s["v0"][:, 1] > 2).astype(np.uint8)
    for name, params in (("voxel_remesh", {"voxel_mm": 0.2}), ("subdivide", {})):
        _, out = run(client, name, {**ONE, "params": params}, {**s, "labels0": top})
        y = out["v0"][:, 1]
        assert out["labels0"][y > 2.3].all() and not out["labels0"][y < 1.7].any()


def test_curve_tools(client):  # noqa: F811
    s = shape(client, kind="sphere", diameter=10, segments=128)
    c = {**s, "curve": ring(3, 4)}
    _, r = run(client, "curve_region", ONE, c)
    assert r["inside"][s["v0"][:, 1] > 4.2].all() and not r["inside"][s["v0"][:, 1] < 3.8].any()
    full = 4 / 3 * np.pi * 125
    vol = {}
    for kind in ("border", "groove", "separate"):
        m, _ = run(client, "curve_strip", {**ONE, "params": {"kind": kind, "closed": True, "width": 0.5, "height": 0.3}}, c)
        assert m["report"]["watertight"], kind
        vol[kind] = m["report"]["volume"]
    assert vol["border"] > full + 1 and vol["groove"] < full - 1 and vol["separate"] < 10
    m, _ = run(client, "curve_trim", {**ONE, "params": {"keep": "outside", "depth": 1}}, c)
    assert m["report"]["watertight"] and m["report"]["volume"] < full - 15
    _, r = run(client, "label_border", {**ONE, "params": {"labels": [1]}}, {**s, "labels0": (s["v0"][:, 1] > 4).astype(np.uint8)})
    assert np.abs(r["curve"][:, 1] - 4).max() < 0.25


def test_offset_hollow_and_edges(client):  # noqa: F811
    c = shape(client, kind="cube", width=6, height=6, depth=6)
    m, _ = run(client, "hollow", {**ONE, "params": {"wall": 1}}, c)
    assert m["report"]["volume"] == pytest.approx(216 - 64, abs=0.5)
    m, _ = run(client, "offset", {**ONE, "params": {"distance": -1}}, c)
    assert m["report"]["size"] == pytest.approx([4, 4, 4], abs=0.02)
    for style in ("round", "chamfer", "bevel"):
        m, _ = run(client, "edge_finish", {**ONE, "params": {"style": style, "size": 0.5, "second": 0.3}}, c)
        assert m["report"]["watertight"] and 205 < m["report"]["volume"] < 215.5, style
    e, _ = run(client, "hollow", {**ONE, "params": {"wall": 4}}, c)
    assert "thinner" in e["error"]
    e, _ = run(client, "solidify", ONE, c)
    assert "already closed" in e["error"]


@pytest.mark.parametrize("perspective", [1.0, 1.5])
def test_drawn_cut(client, perspective):  # noqa: F811
    c = shape(client, kind="cube", width=10, height=10, depth=10)
    # looking along -Z; outline units are 1 mm at z = 0 when the view is parallel
    k0, k1 = (1.0, 1.0) if perspective == 1 else (0.8, 1.2)
    plane = lambda z, k: [0, 0, z, k, 0, 0, 0, k, 0]
    params = {"near": plane(20, k0), "far": plane(-20, k1)}
    square = np.array([[-2, -2], [2, -2], [2, 2], [-2, 2]], np.float32)
    exact = sum((4 * (k0 + (k1 - k0) * (20 - z) / 40)) ** 2 for z in np.linspace(-4.995, 4.995, 1000)) / 100
    for turn in (square, square[::-1]):
        m, _ = run(client, "cut_drawn", {**ONE, "params": {**params, "keep": "outside"}}, {**c, "outline": turn})
        assert 1000 - m["reports"][0]["volume"] == pytest.approx(exact, rel=1e-3)
    m, _ = run(client, "cut_drawn", {**ONE, "params": {**params, "keep": "both"}}, {**c, "outline": square})
    assert sum(r["volume"] for r in m["reports"]) == pytest.approx(1000, abs=0.01)
    e, _ = run(client, "cut_drawn", {**ONE, "params": params}, {**c, "outline": square + 40})
    assert "does not divide" in e["error"]

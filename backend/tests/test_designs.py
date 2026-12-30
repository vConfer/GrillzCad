"""Open faces, windows, textures and fangs, measured on a plain shell and on a grill from the sample scan."""
import manifold3d as m3
import numpy as np
import pytest

from backend.geometry import designs, pave, solid, topology
from backend.geometry.charts import Chart
from backend.geometry.gems import Gem, Seat
from backend.geometry.intersections import self_intersections
from backend.geometry.shell import CUT, INNER
from backend.tests.test_api import client, matrix, run  # noqa: F401
from backend.tests.test_jewelry import grill  # noqa: F401

R, WALL = 9.0, 1.0


@pytest.fixture(scope="module")
def dome():
    """A hollow half ball with a wall of 1 mm, open at the back: a very round tooth."""
    s = m3.Manifold.sphere(R, 180) - m3.Manifold.sphere(R - WALL, 180)
    s = s.trim_by_plane([0, 0, 1], 1.0).refine_to_length(0.3)
    v, f = solid.from_solid(s)
    r = np.linalg.norm(v, axis=1)
    return v.astype(float), f, np.where((r < R - WALL + 0.01) & (v[:, 2] > 1.05), INNER, 0)


def front(v, f, labels, lean=0):
    """The part within 40 degrees of the front, which stands for the tooth."""
    ok = (~np.isin(labels, (INNER, CUT))) & (v[:, 2] > np.cos(np.radians(40)) * np.linalg.norm(v, axis=1)) & (np.linalg.norm(v, axis=1) > R - 0.6)
    return {1: f[ok[f].all(axis=1)]}


REACH = R * np.radians(40)                                    # mm from the middle to the edge of that part


def make(dome, **spec):
    v, f, labels, rep = designs.apply(*dome, np.eye(4), {1: spec}, front)
    a = topology.analyze(v, f)
    assert a["watertight"] and a["components"] == 1 and not a["inside_out"]
    return v, f, labels, rep[1], a


def through(v, f, at):
    """Is there no metal at all on the line from the middle of the ball through `at`?"""
    n = at / np.linalg.norm(at)
    t = v[f]
    e1, e2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    h = np.cross(n, e2)
    det = (e1 * h).sum(1)
    det[np.abs(det) < 1e-12] = np.nan
    u = (-t[:, 0] * h).sum(1) / det
    q = np.cross(-t[:, 0], e1)
    w, far = (q @ n) / det, (e2 * q).sum(1) / det
    return not ((u >= 0) & (w >= 0) & (u + w <= 1) & (far > 0)).any()


def spot(mm, turn=0.0):
    a, b = mm / R, np.radians(turn)
    return R * np.array([np.sin(a) * np.cos(b), np.sin(a) * np.sin(b), np.cos(a)])


@pytest.mark.parametrize("frame,soft", [(1.2, 0.15), (2.0, 0.0)])
def test_open_face_leaves_an_even_frame(dome, frame, soft):
    v, f, labels, rep, a = make(dome, face="open", frame=frame, soft=soft)
    for turn in range(0, 360, 30):
        assert through(v, f, spot(REACH - frame - 0.35, turn)) and not through(v, f, spot(REACH - frame + 0.4, turn))
    assert rep["frame"] == pytest.approx(frame, abs=0.2)
    area = 2 * np.pi * R * R * (1 - np.cos((REACH - frame) / R))
    assert rep["open_mm2"] == pytest.approx(area, rel=0.12)           # a ball does not lie flat without stretch
    gone = topology.analyze(*dome[:2])["volume"] - a["volume"]
    assert gone == pytest.approx(area / R ** 2 * (R ** 3 - (R - WALL) ** 3) / 3, rel=0.12)
    assert len(self_intersections(v, f)) == 0                         # no slivers along the cut
    n = np.linalg.norm(v, axis=1)                                     # nothing on the front around the opening is taken for a cut
    assert not (labels[(n > R - 0.005) & (v[:, 2] > 0) & (np.degrees(np.arccos(np.clip(v[:, 2] / n, -1, 1))) > 40)] == CUT).any()
    # the wall of the opening is marked, the fitting surface keeps its label, and the back is untouched
    assert (labels == CUT).sum() > 100 and (labels == INNER).sum() > 1000
    assert np.abs(np.linalg.norm(v[labels == INNER], axis=1) - (R - WALL)).max() < 0.03


@pytest.mark.parametrize("shape", designs.SHAPES)
def test_windows_keep_the_frame_and_their_direction(dome, shape):
    v, f, labels, rep, _ = make(dome, face="shape", shape=shape, frame=1.0)
    assert rep["frame"] == pytest.approx(1.0, abs=0.25 if shape == "star" else 0.12) and rep["open_mm2"] > 4
    assert through(v, f, spot(0.3, 90))
    q = designs.outline(shape)
    assert np.ptp(q, axis=0).max() == pytest.approx(1)
    if shape in ("heart", "drop"):                            # pointed below, or above
        wide = q[np.abs(q[:, 0]) == np.abs(q[:, 0]).max(), 1].mean()
        assert wide > 0.05 if shape == "heart" else wide < -0.05
    half = make(dome, face="shape", shape=shape, frame=1.0, size=50)[3]
    assert half["open_mm2"] == pytest.approx(rep["open_mm2"] / 4, rel=0.1)


def test_bars_stand_in_the_opening(dome):
    whole = make(dome, face="open", frame=1.0)[3]["open_mm2"]
    v, f, _, rep, _ = make(dome, face="bars", frame=1.0, bars=1, bar=1.0)
    assert not through(v, f, spot(2, 87)) and not through(v, f, spot(2, -93)) and through(v, f, spot(2, 3)) and through(v, f, spot(2, 183))
    assert rep["open_mm2"] == pytest.approx(whole - 2 * (REACH - 1.0), rel=0.06)
    v, f, _, rep, _ = make(dome, face="bars", frame=1.0, bars=2, bar=0.6, cross=True)
    assert rep["open_mm2"] < whole - 4 * 0.6 * 7
    with pytest.raises(designs.DesignError, match="do not fit"):
        make(dome, face="bars", bars=8, bar=1.5)


@pytest.mark.parametrize("texture", designs.TEXTURES)
def test_textures_go_into_the_metal_and_stop_at_the_wall(dome, texture):
    v, f, labels, rep, a = make(dome, face="texture", texture=texture, depth=0.3, scale=1.4)
    r = np.linalg.norm(v, axis=1)
    assert r.max() < R + 0.01 and rep["deepest"] == pytest.approx(0.3, abs=0.05) and not rep["limited"]
    out = (labels == 0) & (v[:, 2] > 0.97 * r)
    assert 0.02 < R - r[out].mean() < 0.28 and np.abs(r[labels == INNER] - (R - WALL)).max() < 0.03
    assert a["volume"] < topology.analyze(*dome[:2])["volume"]
    v, f, labels, rep, _ = make(dome, face="texture", texture=texture, depth=1.0, scale=1.4)
    assert rep["limited"] and rep["deepest"] < 0.75
    assert np.linalg.norm(v[(labels == 0) & (v[:, 2] > 5)], axis=1).min() > R - WALL + 0.25


def test_a_design_that_does_not_fit_says_so(dome):
    with pytest.raises(designs.DesignError, match="no room"):
        designs.apply(*dome, np.eye(4), {1: {"face": "open", "frame": 5}}, lambda v, f, lab, lean: {1: f[(v[f][:, :, 2] > 8).all(axis=1)]})
    v, f = solid.from_solid(m3.Manifold.sphere(R, 160).refine_to_length(0.3))
    with pytest.raises(designs.DesignError, match="solid"):
        designs.apply(v.astype(float), f, np.zeros(len(v), int), np.eye(4), {1: {"face": "open"}}, front)


def test_stones_run_once_around_an_opening(dome):
    v, f, labels, _, _ = make(dome, face="open", frame=2.2)
    seat, gem = Seat(), Gem()
    area = front(v, f, labels)[1]
    p, n, d, chart, look = pave.cover(v, area, [1.3, 1.2, 1.1, 1.0], gem, seat, 0.2)
    assert pave.windows(chart) is not None
    away = R * np.arccos(p[:, 2] / np.linalg.norm(p, axis=1))
    row = d == d.max()
    assert np.ptp(away[row]) < 0.25 and row.sum() > 10
    turn = np.sort(np.degrees(np.arctan2(p[row, 1], p[row, 0])))
    steps = np.diff(np.r_[turn, turn[0] + 360])
    assert steps.max() < 1.1 * steps.min()                    # evenly all round


# ---- through the API ----------------------------------------------------------------------------
def test_a_grill_gets_designs(client, grill):  # noqa: F811
    scan, g = grill
    c = g["v0"].mean(axis=0)
    local = {"v0": (g["v0"] - c).astype(np.float32), "f0": g["f0"], "labels0": g["labels0"], "v1": scan["v0"], "f1": scan["f0"], "labels1": scan["labels0"]}
    two = {"objects": [{"name": "Grill", "matrix": matrix(*c.tolist())}, {"name": "Scan"}]}
    keys = sorted(int(k) for k in np.unique(scan["labels0"]) if k)
    x = {k: scan["v0"][scan["labels0"] == k, 0].mean() for k in keys}
    a, b = sorted(keys, key=lambda k: abs(x[k]))[:2]
    m, r = run(client, "tooth_designs", {**two, "params": {"teeth": [{"key": a, "face": "open", "frame": 1.3}, {"key": b, "face": "plain", "fang": 3}]}}, local, 120)
    assert r is not None, m
    assert m["watertight"] and m["pieces"] == 1 and m["volume"] < m["volume_before"] + 60
    rep = {t["key"]: t for t in m["teeth"]}
    assert rep[a]["open_mm2"] > 5 and rep[b]["longer"] == pytest.approx(3, abs=0.3)
    v = r["v0"] + c
    side = np.sign(x[b])
    tall = lambda q, s: q[q[:, 0] * s > 0.8, 1].max()
    assert tall(v, side) - tall(g["v0"], side) == pytest.approx(3, abs=0.4) and tall(v, -side) == pytest.approx(tall(g["v0"], -side), abs=0.05)
    inner = r["labels0"] == INNER                             # the fit is untouched
    import trimesh
    was = trimesh.Trimesh(g["v0"], g["f0"], process=False)
    assert trimesh.proximity.closest_point(was, v[inner][::4])[1].max() < 0.002 and inner.sum() > 1000


def test_designs_without_a_scan(client, dome):
    v, f, labels = dome
    one = {"objects": [{"name": "Shell"}]}
    arrays = {"v0": v.astype(np.float32), "f0": f.astype(np.uint32)}
    m, r = run(client, "tooth_designs", {**one, "params": {"teeth": [{"key": 1, "spot": [0, 0, R], "face": "shape", "shape": "star", "size": 40}]}}, arrays, 60)
    assert r is not None, m
    assert m["watertight"] and through(r["v0"].astype(float), r["f0"].astype(int), spot(0.2))
    m, r = run(client, "tooth_designs", {**one, "params": {"teeth": [{"key": 1, "spot": [0, 0, R], "fang": 2}]}}, arrays, 60)
    assert r is None and "scan" in str(m)

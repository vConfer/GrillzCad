"""Phase 3: clearance, way on and off, undercuts, wall and relief, against shapes with known answers."""
import re

import manifold3d as m3
import numpy as np
import pytest

from backend.geometry import fitting, solid, topology
from backend.geometry.shell import INNER, RIM
from backend.tests.test_api import client, run  # noqa: F401

UP = np.array([0, 1.0, 0])


def dense(m, size=0.35):
    v, f = solid.from_solid(m.refine_to_length(size))
    return v.astype(np.float64), f


def ball(r=5.0):
    """A smooth 'tooth' whose widest part is at y = 0."""
    return dense(m3.Manifold.sphere(r, 200))


def cap(inner=5.1, outer=5.9, low=0.0):
    """Shell over the ball from y = low upwards, with labels."""
    m = (m3.Manifold.sphere(outer, 200) - m3.Manifold.sphere(inner, 200)).trim_by_plane([0, 1, 0], low)
    v, f = dense(m)
    r = np.linalg.norm(v, axis=1)
    lab = np.where(r < inner + 0.01, INNER, np.where(r > outer - 0.003, 0, RIM)).astype(np.uint8)
    return v, f, lab


def radius(v):
    return np.linalg.norm(v, axis=1)


def test_clearance_and_collision_have_the_right_size_and_sign():
    sv, sf = ball()
    v, f, lab = cap()
    d = fitting.scan_for(v, sv, sf).query(v)[0]
    assert d[lab == INNER] == pytest.approx(0.1, abs=0.006)
    assert d[lab == 0] == pytest.approx(0.9, abs=0.006)
    moved = v + [0.25, 0, 0]
    d = fitting.scan_for(moved, sv, sf).query(moved)[0]
    assert d.min() == pytest.approx(-0.15, abs=0.008) and d[lab == INNER].max() == pytest.approx(0.35, abs=0.008)


def test_nothing_is_inside_an_open_scan_beyond_its_border():
    sv, sf = ball()
    sf = sf[(sv[sf][:, :, 1] > -2).all(axis=1)]                # an open bowl, like a scan
    scan = fitting.Scan(sv, sf)
    p = np.array([[0, 4.5, 0], [0, 5.5, 0], [0, -6.0, 0], [5.5, -3.5, 0]])
    assert (np.sign(scan.query(p)[0]) == [-1, 1, 1, 1]).all()


def test_way_off_measures_how_much_a_cap_has_to_give():
    sv, sf = ball()
    for low, grip in ((0.2, 0.0), (-1.0, 5 - np.sqrt(24)), (-2.0, 5 - np.sqrt(21))):
        v, f, lab = cap(5.0 + 1e-3, 5.8, low)
        p = v[lab == INNER]
        travel = fitting.travel_needed(p, sv, UP)
        assert travel >= 5 - low
        path = fitting.sweep(p, fitting.scan_for(p, sv, sf, UP, travel), UP, fitting.lift_steps(travel))
        assert path.depth.max() == pytest.approx(grip, abs=0.012)
        assert path.depth[-1].max() == 0                     # free at the end


def test_way_off_depends_on_the_direction():
    post = dense(m3.Manifold.cylinder(8, 2, 2, 96).rotate([-90, 0, 0]))
    v, f = dense(m3.Manifold.cylinder(6, 2.9, 2.9, 96).rotate([-90, 0, 0]).translate([0, 3, 0])
                 - m3.Manifold.cylinder(6, 2.1, 2.1, 96).rotate([-90, 0, 0]).translate([0, 2.1, 0]))
    deepest = []
    for u in (UP, fitting.unit([0.5, 1, 0])):
        t = fitting.travel_needed(v, post[0], u)
        deepest.append(fitting.sweep(v, fitting.scan_for(v, *post, u, t), u, fitting.lift_steps(t)).depth.max())
    assert deepest[0] < 0.005 and deepest[1] > 0.5


def test_undercuts_of_a_ball():
    sv, sf = ball()
    got = fitting.undercuts(sv, sf, np.arange(len(sv)), UP)
    y = sv[:, 1]
    want = np.where(y < 0, 5 - np.sqrt(np.maximum(25 - y ** 2, 0)), 0)
    side = y > -4
    assert np.abs(got - want)[side].max() < 0.15 and np.abs(got - want)[side].mean() < 0.02
    assert got[y > 0.3].max() < 0.02
    tilted = fitting.undercuts(sv, sf, np.arange(len(sv)), [1, 1, 0])
    assert tilted[sv @ [1, 1, 0] > 0.5].max() < 0.02 and tilted[sv @ [1, 1, 0] < -4].min() > 0.5


@pytest.mark.parametrize("wall", [0.3, 0.8])
def test_wall_thickness(wall):
    v, f, lab = cap(5.0, 5.0 + wall)
    for labels in (lab, None):
        t = fitting.wall_thickness(v, f, labels)
        assert t[(lab != RIM) & (v[:, 1] > 0.3)] == pytest.approx(wall, abs=0.03)
        assert t.min() > wall - 0.03                           # the sharp edges do not count as thin
    plate = dense(m3.Manifold.cube([10, wall, 10], True))
    t = fitting.wall_thickness(*plate)
    assert t[np.abs(plate[0][:, [0, 2]]).max(axis=1) < 4] == pytest.approx(wall, abs=1e-3)


def test_wall_ignores_a_gap_between_two_plates():
    a = m3.Manifold.cube([8, 1, 8], True)
    v, f = dense(a + a.translate([0, 1.2, 0]) + m3.Manifold.cube([1, 2, 8], True).translate([4, 0.6, 0]))
    t = fitting.wall_thickness(v, f)
    middle = (np.abs(v[:, 0]) < 2) & (np.abs(v[:, 2]) < 3)
    assert t[middle] == pytest.approx(1, abs=1e-3)              # not 0.2, the width of the gap


def test_relief_moves_only_the_inside():
    v, f, lab = cap()
    out, moved = fitting.relieve(v, f, lab, np.full(len(v), 0.1), 0.4)
    deep = (lab == INNER) & (v[:, 1] > 0.5)
    assert radius(out)[deep] == pytest.approx(5.2, abs=0.01)
    assert (out[lab == 0] == v[lab == 0]).all()
    assert topology.analyze(out, f)["watertight"]
    half = 2 * np.pi / 3                                       # volume of half a shell
    lost = topology.volume(v, f) - topology.volume(out, f)
    assert lost == pytest.approx(half * (5.2 ** 3 - 5.1 ** 3), rel=0.05)


def test_relief_stops_at_the_wall_limit():
    v, f, lab = cap()                                          # 0.8 mm of metal
    out, moved = fitting.relieve(v, f, lab, np.full(len(v), 0.5), 0.6)
    assert radius(out)[lab == INNER].max() == pytest.approx(5.3, abs=0.03)
    assert fitting.wall_thickness(out, f, lab)[lab == 0].min() > 0.57


def test_relief_fades_out_around_a_spot():
    v, f, lab = cap()
    top = np.linalg.norm(v[:, [0, 2]], axis=1)
    out, moved = fitting.relieve(v, f, lab, np.where((lab == INNER) & (top < 1), 0.2, 0), 0.4)
    inner = lab == INNER
    assert moved[inner & (top < 0.9)].min() > 0.19
    assert moved[inner & (top > 1.7)].max() < 0.005
    e = np.abs(moved[f] - moved[np.roll(f, -1, axis=1)])[inner[f].all(axis=1)]
    assert e.max() < 0.19                                      # a slope, not a step


# ---- through the API ---------------------------------------------------------------------------------
def pair(low=0.0, shift=(0, 0, 0), inner=5.1):
    sv, sf = ball()
    v, f, lab = cap(inner, 5.9, low)
    move = np.eye(4)
    move[:3, 3] = shift
    a = {"v0": v.astype(np.float32), "f0": f.astype(np.uint32), "labels0": lab,
         "v1": sv.astype(np.float32), "f1": sf.astype(np.uint32)}
    return {"objects": [{"name": "Grill", "matrix": move.T.ravel().tolist()}, {"name": "Scan"}]}, a


def test_fit_check_api(client):  # noqa: F811
    meta, a = pair(low=-1.5)
    m, out = run(client, "fit_check", {**meta, "params": {"direction": [0, 1, 0]}}, a, 120)
    n, k = len(a["v0"]), len(out["lifts"])
    depth = out["depth"].reshape(k, n) * m["depth_unit"]
    assert out["clearance"][a["labels0"] == INNER] == pytest.approx(0.1, abs=0.01)
    assert out["edge"][a["labels0"] == RIM].all() and not out["edge"][a["v0"][:, 1] > 0].any()
    assert out["wall"][out["edge"] == 0] == pytest.approx(0.8, abs=0.03)
    assert depth.max() == pytest.approx(5 - np.sqrt(5.1 ** 2 - 1.5 ** 2), abs=0.02)
    assert depth[0].max() == depth[-1].max() == 0
    meta, a = pair(shift=(0.3, 0, 0))                          # the position of the grill counts
    m, out = run(client, "fit_check", {**meta, "params": {}}, a, 120)
    assert out["clearance"].min() == pytest.approx(-0.2, abs=0.01)
    del a["labels0"]
    bad, _ = run(client, "fit_check", {**meta, "params": {}}, a)
    assert "fitting surface" in bad["error"]


def test_far_away_grill_is_refused(client):  # noqa: F811
    meta, a = pair(shift=(60, 0, 0))
    bad, _ = run(client, "fit_check", {**meta, "params": {}}, a)
    assert "not near" in bad["error"]


def test_fitting_surface_of_an_imported_grill(client):  # noqa: F811
    meta, a = pair()
    known = a.pop("labels0")
    _, out = run(client, "fit_surface", meta, a)
    assert (out["labels0"][known == INNER] == INNER).mean() > 0.95
    outside = a["v0"][:, 1] > 0.6
    assert not out["labels0"][(known == 0) & outside].any() and (out["labels0"] == RIM).any()


@pytest.mark.parametrize("area,amount", [("tight", 0.15), ("path", 0.02), ("masked", 0.1)])
def test_relief_api(client, area, amount):  # noqa: F811
    meta, a = pair(low=-1.8) if area == "path" else pair(shift=(0.2, 0, 0))
    if area == "masked":
        a["mask"] = (a["v0"][:, 1] > 4).astype(np.float32)
    m, out = run(client, "relief", {**meta, "params": {"area": area, "amount": amount, "min_wall": 0.3}}, a, 120)
    assert m["moved_max"] > 0.05 and m["removed_mm3"] > 0
    arrays = {**a, "v0": out["v0"], "f0": out["f0"], "labels0": out["labels0"]}
    c, after = run(client, "fit_check", {**meta, "params": {}}, arrays, 120)
    if area == "tight":
        assert after["clearance"][out["labels0"] == INNER].min() > amount - 0.02
    if area == "path":
        assert after["depth"].max() * c["depth_unit"] < amount + 0.015
    assert topology.analyze(out["v0"], out["f0"].astype(np.int64))["watertight"]


def test_relief_explains_when_there_is_nothing_to_do(client):  # noqa: F811
    meta, a = pair()
    for params, word in (({"area": "tight", "amount": 0.05}, "enough|already"), ({"area": "masked", "amount": 0.1}, "Mask"),
                         ({"area": "all", "amount": 0.1, "min_wall": 0.9}, "wall")):
        bad, _ = run(client, "relief", {**meta, "params": params}, a)
        assert re.search(word, bad["error"])


def test_undercuts_api(client):  # noqa: F811
    _, a = pair()
    scan = {"v0": a["v1"], "f0": a["f1"], "labels0": (a["v1"][:, 1] > -3).astype(np.uint8)}
    _, out = run(client, "undercuts", {"objects": [{"name": "S"}], "params": {"teeth": [1], "direction": [0, 1, 0]}}, scan)
    assert not out["undercut"][scan["labels0"] == 0].any()
    assert out["undercut"].max() == pytest.approx(1.0, abs=0.15)

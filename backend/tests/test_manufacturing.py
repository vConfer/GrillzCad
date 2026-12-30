"""Casting checks and compensation against shapes with known answers."""
import manifold3d as m3
import numpy as np
import pytest

from backend.geometry import manufacturing as mf
from backend.geometry import topology
from backend.geometry.fitting import wall_thickness
from backend.geometry.solid import from_solid
from backend.ops import GeometryError, run_op


class Ctx:
    def progress(self, *a):
        pass


def fine(m, edge=0.25):
    return from_solid(m.refine_to_length(edge))


def call(op, m, params, labels=None):
    v, f = m if isinstance(m, tuple) else fine(m)
    a = {"v0": v, "f0": f.astype(np.uint32)}
    if labels is not None:
        a["labels0"] = labels
    return run_op(op, Ctx(), {"objects": [{"name": "Part"}], "params": params}, a)


box = m3.Manifold.cube


def test_thin_plate_is_found_and_thick_block_is_not():
    for t, bad in ((0.25, True), (0.31, False), (0.6, False)):
        v, f = fine(box([6, 6, t], True))
        (thin, _), _ = mf.thin_parts(v, f, 0.3, 0)
        middle = np.abs(v[:, :2]).max(axis=1) < 2.5
        assert thin[middle].mean() == (1.0 if bad else 0.0), t


def test_edges_and_corners_do_not_count_as_thin():
    v, f = fine(box([5, 5, 5], True))
    (thin, _), (narrow, _) = mf.thin_parts(v, f, 0.6, 0.4)
    assert not thin.any() and not narrow.any()


def test_thin_post_and_narrow_groove():
    block = box([8, 4, 4], True)
    part = block + m3.Manifold.cylinder(1.5, 0.1, quality=24).translate([2, 0, 1.9]) - box([0.2, 6, 1], True).translate([-2, 0, 2])
    v, f = fine(part)
    (thin, _), (narrow, _) = mf.thin_parts(v, f, 0.3, 0.3)
    post = v[:, 2] > 2.3
    assert thin[post].mean() > 0.95 and not thin[v[:, 2] < 1.4].any()
    deep = (np.abs(v[:, 1]) < 1.5) & (np.abs(v[:, 0] + 2) < 0.11) & (v[:, 2] < 1.75) & (v[:, 2] > 1.4)
    assert narrow[deep].mean() > 0.95 and not narrow[v[:, 0] > 0].any()
    wide = mf.thin_parts(v, f, 0.15, 0.15)
    assert not wide[0][0].any() and not wide[1][0].any()


def test_check_reports_wall_hollow_and_size():
    shell = box([10, 6, 6], True) - box([9, 5, 5], True)
    meta, out = call("casting_check", shell, {"wall": 0.6, "feature": 0.3, "gap": 0.2, "up": [0, 0, 1]})
    assert meta["wall_min"] == pytest.approx(0.5, abs=0.01)
    assert meta["hollows"] == [pytest.approx(225, rel=1e-3)] and meta["pieces"] == 1 and meta["crossings"] == 0
    assert (out["codes"] == mf.WALL).any() and meta["area"]["feature"] == 0
    assert np.allclose(sorted(meta["print"]["size"]), [6, 6, 10], atol=1e-3)
    assert meta["volume"] == pytest.approx(135, rel=1e-4)


def test_islands_and_hanging_faces():
    # a T with a drop hanging from its arm: the arms hang, and the drop starts in the air
    part = box([2, 2, 6], True) + box([10, 2, 1], True).translate([0, 0, 3]) + box([0.8, 0.8, 1.5], True).translate([4, 0, 2])
    v, f = fine(part)
    p = mf.printing(v, f, None, [0, 0, 1], 45, layer=0.1)
    assert len(p.islands) == 1 and np.allclose(p.islands[0], [4, 0, 1.25], atol=0.45)
    assert p.area == pytest.approx(2 * 2 + 8 * 2, rel=0.03)       # foot, arms and the end of the drop
    q = mf.printing(v, f, None, [0, 0, -1], 45, layer=0.1)
    assert not q.islands
    up = mf.best_way_up(v, f, None)
    assert mf.hanging_faces(v, f, up, 45)[1][mf.hanging_faces(v, f, up, 45)[0]].sum() < 12


def test_compensation_is_exact():
    meta, out = call("compensate", box([20, 10, 5], True), {"cast": 2, "print": [0.5, 0, 1]})
    size = np.ptp(out["v0"], axis=0)
    assert np.allclose(size, [20 / 0.98 / 0.995, 10 / 0.98, 5 / 0.98 / 0.99], atol=2e-4)
    # after shrinking, the part has the ordered size
    assert size[0] * 0.98 * 0.995 == pytest.approx(20, abs=2e-4)
    with pytest.raises(GeometryError):
        call("compensate", box([1, 1, 1]), {})


def test_polish_allowance_spares_seats_and_the_inside():
    seat = m3.Manifold.cylinder(1.0, 0.68, quality=48).translate([0, 0, 1.2])
    part = box([12, 8, 4], True) - seat
    v, f = fine(part, 0.2)
    labels = np.where(v[:, 2] < -1.99, 1, 0).astype(np.uint8)       # the bottom is the fitting surface
    meta, out = call("compensate", (v, f), {"polish": 0.06}, labels)
    w = out["v0"]
    assert np.allclose(w[labels == 1], v[labels == 1], atol=1e-5)
    top = (v[:, 2] > 1.999) & (np.hypot(v[:, 0], v[:, 1]) > 1.2) & (np.abs(v[:, 0]) < 5.5) & (np.abs(v[:, 1]) < 3.5)
    assert np.allclose(w[top, 2] - v[top, 2], 0.06, atol=0.004)
    floor = (np.abs(v[:, 2] - 1.2) < 1e-3) & (np.hypot(v[:, 0], v[:, 1]) < 0.6)
    assert floor.any() and np.abs(w[floor] - v[floor]).max() < 0.004
    assert meta["crossings"] == 0 and topology.analyze(w, f)["watertight"]
    assert (out["labels0"] == labels).all()


def test_open_mesh_is_refused():
    v, f = fine(box([2, 2, 2], True))
    with pytest.raises(GeometryError, match="closed"):
        call("casting_check", (v, f[:-3]), {})


def test_metal_behind_a_seat_has_the_limit_of_the_seat():
    """The thin metal behind a seat reaches a little beside the stone; a plain thin place does not get that limit."""
    plate = box([12, 12, 1.2], True).translate([0, 0, -0.6]).refine_to_length(0.12)
    cone = m3.Manifold.cylinder(0.85, 0.3, 0.68, 48).translate([0, 0, -0.85])
    groove = box([0.8, 6, 1.65], True).translate([4, 0, -1.2])            # leaves 0.375 mm, far from the stone
    v, f = from_solid(plate - cone - groove)
    wall = wall_thickness(v, f)
    behind = mf.behind_seats(v, f, np.array([[0, 0, 0, 0, 0, 1.0, 0.68]]), wall)
    thin = wall < 0.495
    near = np.linalg.norm(v[:, :2], axis=1) < 1.5
    assert (thin & near).any() and behind[thin & near].all()
    assert (thin & ~near).any() and not behind[thin & ~near].any()

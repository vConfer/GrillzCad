"""Geometry checks against shapes whose exact answers are known."""
import numpy as np
import pytest
import trimesh

from backend.geometry import intersections, meshio, orient, refine, repair, samples, sdf, solid, topology


def box(size=(10, 10, 10), n=1):
    return solid.from_solid(solid.primitive("cube", dict(width=size[0], height=size[1], depth=size[2], divisions=n)))


def ball(d=10, seg=96):
    return solid.from_solid(solid.primitive("sphere", dict(diameter=d, segments=seg)))


def distance_to(v, f, pts):
    return trimesh.Trimesh(v, f, process=False).nearest.on_surface(pts)[1]


# ---- analysis ---------------------------------------------------------------
def test_analyze_box():
    r = topology.analyze(*box((10, 20, 30)))
    assert r["watertight"] and r["components"] == 1 and not r["inside_out"]
    assert r["size"] == pytest.approx([10, 20, 30])
    assert r["volume"] == pytest.approx(6000) and r["area"] == pytest.approx(2200)


def test_analyze_finds_each_defect():
    v, f = box(n=4)
    hole = topology.analyze(v, f[1:])
    assert (hole["holes"], hole["boundary_edges"], hole["watertight"], hole["volume"]) == (1, 3, False, None)
    flipped = f.copy()
    flipped[0] = flipped[0, ::-1]
    assert topology.analyze(v, flipped)["flipped_edges"] == 3
    assert topology.analyze(v, f[:, ::-1])["inside_out"]
    fin = np.vstack([f, [f[0, 0], f[0, 1], len(v)]])
    assert topology.analyze(np.vstack([v, [[20, 20, 20]]]), fin)["nonmanifold_edges"] == 1


def test_touching_vertex():
    v, f = box()
    w = v + 10                                   # second cube shares exactly one corner
    v2, f2 = repair.weld(np.vstack([v, w]), np.vstack([f, f + len(v)]))
    r = topology.analyze(v2, f2, deep=True)
    assert r["watertight"] and r["nonmanifold_vertices"] == 1
    assert topology.analyze(v, f, deep=True)["nonmanifold_vertices"] == 0


# ---- repair -----------------------------------------------------------------
def test_weld_triangle_soup():
    v, f = ball()
    v2, f2 = repair.weld(v[f].reshape(-1, 3), np.arange(3 * len(f)).reshape(-1, 3))
    assert len(v2) == len(v) and topology.analyze(v2, f2)["watertight"]


def test_weld_tolerance():
    v, f = ball()
    soup = v[f].reshape(-1, 3) + np.random.default_rng(0).uniform(-1e-3, 1e-3, (3 * len(f), 3))
    idx = np.arange(3 * len(f)).reshape(-1, 3)
    assert not topology.analyze(*repair.weld(soup, idx))["watertight"]
    assert topology.analyze(*repair.weld(soup, idx, 0.01))["watertight"]


def test_repair_random_damage():
    """Flip a third of the faces, cut holes, add debris, and get the ball back."""
    rng = np.random.default_rng(1)
    v, f = ball(20)
    vol = topology.volume(v, f)
    keep = np.ones(len(f), bool)
    keep[rng.choice(len(f), 25, replace=False)] = False
    g = f[keep]
    flip = rng.random(len(g)) < 0.33
    g[flip] = g[flip, ::-1]
    dv, df = ball(0.2, 8)
    v2, f2, log = repair.repair(np.vstack([v, dv + 30]), np.vstack([g, df + len(v)]), min_part_share=0.05)
    r = topology.analyze(v2, f2)
    assert r["watertight"] and r["components"] == 1 and r["volume"] == pytest.approx(vol, rel=2e-3)
    assert len(log) == 3


def test_repair_large_nonplanar_hole_and_limit():
    v, f = ball(20)
    c = v[f].mean(axis=1)
    open_f = f[c[:, 1] > -2 + 3 * np.sin(c[:, 0])]
    v2, f2, _ = repair.repair(v, open_f)
    assert topology.analyze(v2, f2)["watertight"]
    v3, f3, log = repair.repair(v, open_f, max_hole_mm=10)
    assert topology.analyze(v3, f3)["holes"] == 1 and "open" in log[-1]


def test_repair_keeps_cavity():
    v, f = box((10, 10, 10))
    w, g = box((4, 4, 4))
    v2, f2, _ = repair.repair(np.vstack([v, w]), np.vstack([f, g[:, ::-1] + len(v)]))
    assert topology.volume(v2, f2) == pytest.approx(1000 - 64)


# ---- self-intersection ------------------------------------------------------
def test_no_false_intersections():
    for v, f in (ball(), box(n=6), solid.from_solid(samples.dental_arch(48))):
        assert len(intersections.self_intersections(v, f)) == 0


def test_finds_crossing_solids_like_brute_force():
    v, f = ball(10, 24)
    w, g = box((8, 3, 3), 3)
    w = w + [4, 0.3, 0.2]
    V, F = np.vstack([v, w]), np.vstack([f, g + len(v)])
    found = intersections.self_intersections(V, F)
    a, b = np.triu_indices(len(F), 1)
    hit = intersections._pairs_cross(V.astype(float), F, a, b)
    assert len(found) > 20 and np.array_equal(found, np.unique(np.concatenate(hit)))


# ---- booleans ---------------------------------------------------------------
def test_boolean_volumes_exact():
    a = solid.to_solid(*box())
    b = solid.to_solid(box()[0] + [5, 5, 5], box()[1])
    assert solid.boolean([a, b], "union").volume() == pytest.approx(1875)
    assert solid.boolean([a, b], "subtract").volume() == pytest.approx(875)
    assert solid.boolean([a, b], "intersect").volume() == pytest.approx(125)


def test_open_mesh_is_explained():
    v, f = box()
    with pytest.raises(solid.NotSolid, match="1 hole"):
        solid.to_solid(v, f[1:], "Cup")
    with pytest.raises(solid.NotSolid, match="inside out"):
        solid.to_solid(v, f[:, ::-1])


def test_primitives_dimensions():
    for kind, p, vol in (("cylinder", dict(diameter=4, height=9, segments=256), np.pi * 4 * 9),
                         ("cone", dict(diameter=6, height=5, segments=256), np.pi * 9 * 5 / 3)):
        v, f = solid.from_solid(solid.primitive(kind, p))
        assert np.ptp(v[:, 1]) == pytest.approx(p["height"])
        assert np.ptp(v[:, 0]) == pytest.approx(p["diameter"], abs=1e-3)
        assert topology.volume(v, f) == pytest.approx(vol, rel=1e-3)


# ---- voxel remesh -----------------------------------------------------------
def test_remesh_accuracy():
    v, f = ball(12)
    for pitch in (0.4, 0.2):
        v2, f2 = sdf.voxel_remesh(v, f, pitch)
        r = topology.analyze(v2, f2)
        assert r["watertight"] and r["components"] == 1
        assert r["volume"] == pytest.approx(topology.volume(v, f), rel=0.003)
        assert distance_to(v, f, v2).max() < 0.05 * pitch


def test_remesh_big_triangles_and_size():
    v, f = box((10, 6, 8))           # 12 triangles, each covering many grid cells
    v2, f2 = sdf.voxel_remesh(v, f, 0.25)
    assert np.ptp(v2, axis=0) == pytest.approx([10, 6, 8], abs=0.02)
    assert topology.analyze(v2, f2)["volume"] == pytest.approx(480, rel=0.01)


def test_remesh_merges_overlap():
    v, f = box()
    v2, f2 = sdf.voxel_remesh(np.vstack([v, v + 5]), np.vstack([f, f + len(v)]), 0.25)
    r = topology.analyze(v2, f2)
    assert r["watertight"] and r["components"] == 1 and r["volume"] == pytest.approx(1875, rel=0.01)


def test_grid_limit_is_reported():
    with pytest.raises(sdf.GridTooLarge, match="or larger"):
        sdf.signed_distance_grid(*box((100, 100, 100)), 0.05)


def test_distance_field_offset():
    """The field is a true distance: the 1 mm level set of a sphere is a sphere 2 mm wider."""
    v, f = ball(10)
    g = sdf.signed_distance_grid(v, f, 0.2, band=1.6)
    o, _ = sdf.extract_surface(g, 1.0)
    assert np.linalg.norm(o, axis=1) == pytest.approx(6.0, abs=0.02)


# ---- resolution -------------------------------------------------------------
def test_local_refine_has_no_gaps():
    v, f = ball(10, 48)
    sel = v[f].mean(axis=1)[:, 0] > 2
    for _ in range(3):
        n = len(f)
        v, f, _ = refine.refine_faces(v, f, sel)
        r = topology.analyze(v, f)
        assert r["watertight"] and len(f) > n
        sel = v[f].mean(axis=1)[:, 0] > 2
    assert r["volume"] == pytest.approx(topology.volume(*ball(10, 48)), rel=1e-6)


def test_loop_subdivision():
    v, f = box(n=2)
    v2, f2 = refine.loop_subdivide(v, f)
    assert len(f2) == 4 * len(f) and topology.analyze(v2, f2)["watertight"]
    w, g = ball(10)
    w2, g2 = refine.loop_subdivide(w, g)
    assert np.linalg.norm(w2, axis=1) == pytest.approx(5, abs=0.02)
    # matches a reference implementation (interior rule; trimesh uses the same weights)
    t = trimesh.Trimesh(v, f, process=False).subdivide_loop(1)
    assert np.sort(v2, axis=0) == pytest.approx(np.sort(t.vertices, axis=0), abs=1e-5)


def test_decimate():
    v, f = ball(12, 256)
    v2, f2 = refine.decimate(v, f, len(f) // 10)
    assert len(f2) == pytest.approx(len(f) / 10, rel=0.1)
    assert distance_to(v, f, v2).max() < 0.03 and topology.analyze(v2, f2)["watertight"]


# ---- files and orientation --------------------------------------------------
@pytest.mark.parametrize("fmt", ["stl", "obj", "ply"])
def test_file_roundtrip(fmt):
    v, f = ball(12.345)
    data = meshio.write([("A", v, f), ("B", v + 20, f)], fmt)
    parts = meshio.read(data, fmt)
    v2, f2 = repair.weld(np.vstack([p[1] for p in parts]),
                         np.vstack([p[2] + sum(len(q[1]) for q in parts[:i]) for i, p in enumerate(parts)]))
    r = topology.analyze(v2, f2)
    assert r["watertight"] and r["components"] == 2
    assert r["size"] == pytest.approx((np.ptp(v, axis=0) + 20).tolist(), abs=2e-5)


def test_glb_import():
    scene = trimesh.Scene([trimesh.creation.box((1, 2, 3))])
    (_, v, f), = meshio.read(scene.export(file_type="glb"), "glb")
    assert np.ptp(v, axis=0) == pytest.approx([1, 2, 3])


def test_bad_file():
    with pytest.raises(ValueError):
        meshio.read(b"hello, not a mesh", "glb")
    with pytest.raises(ValueError, match="not supported"):
        meshio.read(b"", "step")


def test_auto_orient_arch():
    v, f = solid.from_solid(samples.dental_arch(32))
    # an open scan: only the side facing the scanner (away from the gum base)
    keep = topology.face_normals(v, f)[:, 1] > -1e-6
    v, f = repair.compact(v, f[keep])
    for seed in range(4):
        r = trimesh.transformations.random_rotation_matrix(np.random.default_rng(seed).random(3))[:3, :3]
        back = orient.auto_orient(v @ r.T, f)
        assert np.linalg.det(back) == pytest.approx(1)
        total = back @ r
        assert np.degrees(np.arccos(np.clip(total[1, 1], -1, 1))) < 12, "biting edge up"
        assert np.degrees(np.arccos(np.clip(total[2, 2], -1, 1))) < 12, "front teeth forward"

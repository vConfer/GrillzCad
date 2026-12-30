"""Phase 2: segmentation, shells, surface curves, offsets. Sizes are checked against known geometry."""
import manifold3d as m3
import numpy as np
import pytest
from scipy.spatial import cKDTree

from backend.geometry import curves, offsets, refine, repair, samples, sdf, segmentation, shell, solid, topology


@pytest.fixture(scope="module")
def arch():
    v, f = solid.from_solid(samples.dental_arch())
    v = v.astype(np.float64)
    labels, teeth = segmentation.segment(v, f)
    return v, f, labels, teeth


@pytest.fixture(scope="module")
def grill(arch):
    v, f, labels, teeth = arch
    six = [t.label for t in teeth if t.position <= 3]
    # without finish on the outside, so that its size is exact; polish and groove have their own tests
    p = shell.ShellParams(pitch=0.16, thickness=0.8, clearance=0.06, undercut=0.1, polish=0, groove=0)
    return p, six, shell.build_shell(v, f, labels, six, p)


def sphere(r=5.0, n=128):
    return solid.from_solid(m3.Manifold.sphere(r, n))


def distance(v, f, p):
    return shell.Nearest(v, f, 0.1).query(np.asarray(p, float))[0]


# ---- segmentation ---------------------------------------------------------------------------
def test_segmentation_finds_every_sample_tooth(arch):
    v, f, labels, teeth = arch
    assert len(teeth) == 12
    assert sorted((t.side, t.position) for t in teeth) == sorted((s, p) for s in (-1, 1) for p in range(1, 7))
    for t in teeth:                                  # known full widths of the sample teeth
        assert t.width == pytest.approx(2 * samples.TEETH[t.position - 1][0], abs=2.1)
    assert (labels[v[:, 1] < -1.5] == 0).all()         # the base is gum
    assert (labels[v[:, 1] > 6] > 0).mean() > 0.97   # the crowns are teeth


def test_sensitivity_never_reduces_the_number_of_teeth(arch):
    v, f, *_ = arch
    n = [len(segmentation.segment(v, f, s)[1]) for s in (0.0, 0.5, 1.0)]
    assert n[0] <= n[1] <= n[2]


def test_each_tooth_is_one_connected_patch(arch):
    v, f, labels, teeth = arch
    for t in teeth:
        fi = f[(labels[f] == t.label).all(axis=1)]
        size = np.bincount(topology.face_components(fi))
        assert size.max() > 0.98 * size.sum()


@pytest.mark.parametrize("tilt", [[9, 0, 0], [-11, 0, 0], [3, 0, 8]])
def test_segmentation_of_a_tilted_scan(arch, tilt):
    v, f, labels, _ = arch
    m = m3.Manifold.cube([1, 1, 1]).rotate(tilt)
    r = np.array([m3.Manifold.sphere(1, 4).translate(e).rotate(tilt).bounding_box() for e in np.eye(3)])
    axes = (r[:, :3] + r[:, 3:]) / 2                 # where the unit vectors go
    del m
    got, teeth = segmentation.segment(v @ axes, f)
    assert len(teeth) == 12
    assert (got == labels).mean() > 0.97


def test_segmentation_refuses_a_ball():
    with pytest.raises(segmentation.SegmentationError):
        segmentation.segment(*sphere())


def seam(v, f):
    """Where the sample teeth stand in the gum: the only sharp folds low on the arch."""
    surf = segmentation.Surface(v, f)
    fold = surf.bend < -1.5
    p = (surf.v[surf.i[fold]] + surf.v[surf.j[fold]]) / 2
    return p[p[:, 1] < 4]


def scanned(body):
    """Even small triangles without sharp corners, as from a scanner."""
    v, f = sdf.voxel_remesh(*solid.from_solid(body), 0.2)
    return v.astype(np.float64), f


@pytest.fixture(scope="module")
def scan():
    v, f = scanned(samples.dental_arch())
    return v, f, segmentation.segment_scan(v, f)


def test_gum_line_lies_in_the_crease(arch, scan):
    v, f, (_, _, labels, *_) = scan
    line = shell._border_points(segmentation.Surface(v, f), labels > 0, labels == 0)
    d, _ = cKDTree(seam(arch[0], arch[1])).query(line)
    assert np.median(d) < 0.2 and np.percentile(d, 95) < 0.5


def test_gum_line_does_not_wobble(scan):
    v, f, (_, _, labels, *_) = scan
    for k in (1, 6, 7):
        fine = curves.border_loops(v, f, labels == k, smooth_mm=0.2, spacing=0.1)[0]
        calm = curves.border_loops(v, f, labels == k, smooth_mm=1.0, spacing=0.05)[0]
        d, _ = cKDTree(calm).query(fine)
        assert np.median(d) < 0.12 and np.percentile(d, 75) < 0.2    # the rest are the points between the teeth


def test_scan_noise_between_teeth_is_cut_off(arch):
    """A thin skin in front of the gap between the front teeth that hangs on to one of them."""
    skin = m3.Manifold.cube([5.4, 3.6, 0.5], True).rotate([0, 32, 0]).translate([0.7, 4.8, 44.6])
    v, f = scanned(samples.dental_arch() + skin)
    nv, nf, labels, teeth, removed = segmentation.segment_scan(v, f)
    assert removed > 15 and len(teeth) == 12 and len(labels) == len(nv)
    a = topology.analyze(nv, nf)
    assert a["watertight"] and a["components"] == 1
    assert distance(arch[0], arch[1], v).max() > 1.5
    assert distance(arch[0], arch[1], nv).max() < 0.3       # nothing of the skin is left standing
    kept = cKDTree(nv).query(v)[0] < 1e-9
    assert kept.mean() > 0.98                               # and the rest of the scan is untouched
    fn = topology.face_normals(nv, nf)
    turned = np.einsum("ij,ij->i", fn, segmentation.Surface(nv, nf).n[nf].mean(axis=1)) / np.linalg.norm(fn, axis=1)
    fresh = cKDTree(v).query(nv)[0] > 1e-9
    assert turned[fresh[nf].all(axis=1)].min() > 0.5        # no folds where the skin was cut off
    same = segmentation.segment_scan(v, f, clean=False)
    assert same[4] == 0 and same[0] is v


def test_a_clean_scan_is_left_alone(scan):
    v, f, (nv, nf, _, _, removed) = scan
    assert removed == 0 and nv is v and nf is f


def test_patch_continues_a_sphere():
    v, f = scanned(m3.Manifold.sphere(5.0, 96))
    keep = ~(v[f][:, :, 1] > 4.6).any(axis=1)
    g = f[keep]
    loop = topology.boundary_loops(g)
    assert len(loop) == 1
    pv, pf = refine.patch(v, g, loop[0])
    a = topology.analyze(*repair.compact(pv, pf))
    assert a["watertight"]
    r = np.linalg.norm(pv[len(v):], axis=1)
    assert len(r) > 50 and np.abs(r - 5).max() < 0.06


# ---- shell --------------------------------------------------------------------------------------
def test_shell_is_one_closed_solid(grill):
    p, six, r = grill
    a = topology.analyze(r.v, r.f)
    assert a["watertight"] and a["components"] == 1 and not a["inside_out"]
    solid.to_solid(r.v, r.f)                         # accepted by the exact solid kernel
    assert r.report["pieces"] == 1


def test_shell_keeps_the_clearance_and_the_wall(arch, grill):
    v, f, *_ = arch
    p, six, r = grill
    d = distance(v, f, r.v)
    assert d.min() > p.clearance - 0.04
    inner = r.labels == shell.INNER
    assert np.median(d[inner]) == pytest.approx(p.clearance, abs=0.01)
    assert r.report["wall_typical"] == pytest.approx(p.thickness, abs=0.03)
    assert r.report["wall_min"] > p.thickness - 0.05
    m = solid.to_solid(r.v, r.f) ^ solid.to_solid(v, f)
    assert m.volume() < 1e-3                         # metal and teeth never overlap


def test_shell_comes_off_along_its_direction(arch, grill):
    v, f, *_ = arch
    p, six, r = grill
    teeth, metal = solid.to_solid(v, f), solid.to_solid(r.v, r.f)
    for lift in (0.5, 1.5, 3.0, 6.0):
        hit = teeth ^ metal.translate([0, lift, 0])
        if hit.is_empty():
            continue
        # it may only touch by the allowed grip
        deep = solid.from_solid(hit)[0] - [0, lift, 0]
        assert distance(r.v, r.f, deep).max() < p.undercut + 0.06


def test_shell_covers_only_the_selected_teeth(arch, grill):
    v, f, labels, teeth = arch
    p, six, r = grill
    crowns = {t.label: v[(labels == t.label) & (v[:, 1] > t.center[1])] for t in teeth}
    for t in teeth:
        d = distance(r.v, r.f, crowns[t.label])
        if t.label in six:
            assert np.median(d) < p.clearance + 0.03
        else:
            assert np.median(d) > 1


def test_gum_margin_moves_the_edge(arch):
    v, f, labels, teeth = arch
    one = [next(t.label for t in teeth if t.side == 1 and t.position == 1)]
    low = {}
    for margin in (0.3, 2.3):
        r = shell.build_shell(v, f, labels, one, shell.ShellParams(pitch=0.16, gum_margin=margin, undercut=1.0))
        front = r.v[(r.labels == shell.INNER) & (np.abs(r.v[:, 0] - r.v[:, 0].mean()) < 1) & (r.v[:, 2] > np.median(r.v[:, 2]))]
        low[margin] = front[:, 1].min()
    assert low[2.3] - low[0.3] == pytest.approx(2.0, abs=0.35)


def test_unconnected_teeth_become_separate_pieces(arch):
    v, f, labels, teeth = arch
    two = [t.label for t in teeth if t.position in (4, 5) and t.side == 1]
    r = shell.build_shell(v, f, labels, two, shell.ShellParams(pitch=0.16, connected=False))
    assert r.report["pieces"] == 2


def test_raised_rim_is_thicker_only_at_the_edge(arch):
    v, f, labels, teeth = arch
    one = [teeth[3].label]
    a, b = (shell.build_shell(v, f, labels, one, shell.ShellParams(pitch=0.12, border_width=0.6, border_height=h))
            for h in (0.0, 0.3))
    assert b.report["volume_mm3"] > a.report["volume_mm3"] + 1
    d = distance(a.v, a.f, b.v)
    assert np.percentile(d, 99.5) == pytest.approx(0.3, abs=0.08)
    assert (d < 0.02).mean() > 0.5


@pytest.mark.parametrize("style", ["round", "chamfer", "square"])
def test_edge_styles_change_the_volume(style):
    a = np.linspace(-1, 1, 201)
    x, y = np.meshgrid(a, a)
    field = shell.combine_edge(x, y, 0.4, style)
    lost = ((np.maximum(x, y) < 0) & (field > 1e-9)).mean() * 4
    assert lost == pytest.approx({"round": 0.16 * (1 - np.pi / 4), "chamfer": 0.08, "square": 0}[style], abs=0.012)


def test_bad_settings_are_explained(arch):
    v, f, labels, teeth = arch
    with pytest.raises(shell.ShellError, match="Select"):
        shell.build_shell(v, f, labels, [], shell.ShellParams())
    with pytest.raises(shell.ShellError, match="detail"):
        shell.build_shell(v, f, labels, [1], shell.ShellParams(thickness=0.3, pitch=0.2))


def test_best_direction_of_a_tilted_cone():
    tilt = np.radians(12)
    cone = m3.Manifold.cylinder(8, 4, 3.4, 96).rotate([-90, 0, 0])          # tapers towards +Y
    v, f = solid.from_solid(cone.rotate([12, 0, 0]))
    side = np.ones(len(v), int)
    u, left = shell.best_direction(v, f, side, [1])
    # any direction within the taper is free of undercuts, so the found one is near the axis
    axis = np.array([0, np.cos(tilt), np.sin(tilt)])
    assert np.degrees(np.arccos(u @ axis)) < 6


# ---- curves ----------------------------------------------------------------------------------------
def ring(r, angle, n=40):
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    s, c = np.sin(angle), np.cos(angle)
    return np.stack([r * s * np.cos(t), np.full(n, r * c), r * s * np.sin(t)], 1)


def test_region_inside_a_drawn_circle():
    v, f = sphere()
    inside = curves.region_inside(v, f, ring(5, np.radians(40)))
    angle = np.degrees(np.arccos(np.clip(v[:, 1] / 5, -1, 1)))
    assert inside[angle < 37].all() and not inside[angle > 43].any()


@pytest.mark.parametrize("profile", ["flat", "round"])
def test_border_follows_a_curved_surface(profile):
    v, f = sphere()
    w, h = 0.5, 0.3
    sv, sf = curves.strip(v, f, ring(5, np.radians(50)), True, w, h, profile, rounding=0.05)
    a = topology.analyze(sv, sf)
    assert a["watertight"] and a["components"] == 1
    r = np.linalg.norm(sv, axis=1)
    assert r.max() == pytest.approx(5 + h, abs=0.02)
    top = np.degrees(np.arccos(sv[:, 1] / r))[r > 5.02]
    assert np.radians(np.ptp(top)) * 5 == pytest.approx(w, abs=0.05)          # width measured on the ball
    joined = solid.to_solid(v, f) + solid.to_solid(sv, sf)
    length = 2 * np.pi * 5 * np.sin(np.radians(50))
    shape = 1.0 if profile == "flat" else np.pi / 4
    assert joined.volume() - solid.to_solid(v, f).volume() == pytest.approx(length * w * h * shape, rel=0.08)


def test_groove_depth():
    v, f = sphere()
    sv, sf = curves.strip(v, f, ring(5, np.radians(50)), True, 0.5, 0.3, "flat", rounding=0.02, groove=True)
    cut = solid.to_solid(v, f) - solid.to_solid(sv, sf)
    length = 2 * np.pi * 5 * np.sin(np.radians(50))
    assert solid.to_solid(v, f).volume() - cut.volume() == pytest.approx(length * 0.15, rel=0.1)


def test_trim_cuts_a_window_through_a_wall():
    wall = m3.Manifold.sphere(5, 128) - m3.Manifold.sphere(4.2, 128)
    v, f = solid.from_solid(wall)
    sv, sf = curves.trim_wall(v, f, ring(5, np.radians(30)), 1.0)
    left = solid.to_solid(v, f) - solid.to_solid(sv, sf)
    cap = 2 * np.pi * (1 - np.cos(np.radians(30))) * (5 ** 3 - 4.2 ** 3) / 3
    assert wall.volume() - left.volume() == pytest.approx(cap, rel=0.05)
    assert left.genus() == 0 and len(left.decompose()) == 1                   # opened: inside joins outside


def test_border_loop_of_a_region():
    v, f = sphere()
    loop = curves.border_loops(v, f, v[:, 1] > 3)[0]
    assert np.abs(loop[:, 1] - 3).max() < 0.15
    assert topology.loop_length(loop, np.arange(len(loop))) == pytest.approx(2 * np.pi * 4, rel=0.03)


# ---- offsets -----------------------------------------------------------------------------------------
def box(x=6, y=4, z=5):
    return solid.from_solid(m3.Manifold.cube([x, y, z], True))


@pytest.mark.parametrize("d", [0.5, -0.5])
def test_offset_of_a_ball(d):
    v, f = sphere(4)
    ov, of = offsets.offset(v, f, d, 0.15)
    assert np.linalg.norm(ov, axis=1) == pytest.approx(4 + d, abs=0.02)


def test_round_edges_of_a_box():
    v, f = box()
    r = 0.6
    ov, of = offsets.round_edges(v, f, r, 0.1)
    lost = (1 - np.pi / 4) * r * r * 4 * ((6 - 2 * r) + (4 - 2 * r) + (5 - 2 * r)) + (8 - 4 / 3 * np.pi) * r ** 3
    assert 120 - topology.volume(ov, of) == pytest.approx(lost, rel=0.08)
    assert np.abs(ov).max(axis=0) == pytest.approx([3, 2, 2.5], abs=0.01)


def test_round_only_masked_edges():
    v, f = solid.from_solid(m3.Manifold.cube([6, 4, 5], True).refine(12))
    ov, _ = offsets.round_edges(v, f, 0.5, 0.1, (v[:, 1] > 1.7).astype(float))
    corner = lambda y: np.linalg.norm(ov - [3, y, 2.5], axis=1).min()
    assert corner(2) > 0.2 and corner(-2) < 0.15


def test_chamfer_of_a_box():
    v, f = box()
    c = 0.5
    s, n = offsets.chamfer(solid.to_solid(v, f), v, f, c, c)
    assert n == 12
    # three chamfers meet in every corner: compare with exact half-space cuts
    exact = m3.Manifold.cube([6, 4, 5], True)
    for i, j in ((0, 1), (0, 2), (1, 2)):
        for a in (-1, 1):
            for b in (-1, 1):
                nrm = np.zeros(3)
                nrm[i], nrm[j] = -a, -b
                half = np.array([3, 2, 2.5])
                exact = exact.trim_by_plane((nrm / 2 ** 0.5).tolist(), -(half[i] + half[j] - c) / 2 ** 0.5)
    assert s.volume() == pytest.approx(exact.volume(), rel=1e-3)


def test_bevel_of_a_cylinder_rim():
    v, f = solid.from_solid(solid.primitive("cylinder", {"diameter": 10, "height": 4, "segments": 128}))
    s, n = offsets.chamfer(solid.to_solid(v, f), v, f, 0.8, 0.4, 45)
    assert n == 256
    ring_area = 0.8 * 0.4 / 2
    lost = 2 * ring_area * 2 * np.pi * (5 - 0.8 / 3)                             # Pappus, two rims
    assert solid.to_solid(v, f).volume() - s.volume() == pytest.approx(lost, rel=0.02)


def test_solidify_open_square():
    a = np.linspace(-3, 3, 13)
    x, z = np.meshgrid(a, a, indexing="ij")
    v = np.stack([x.ravel(), 0 * x.ravel(), z.ravel()], 1)
    i = np.arange(169).reshape(13, 13)
    q = np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4)
    f = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    for side, lo, hi in (("outside", 0, 0.6), ("inside", -0.6, 0), ("both", -0.3, 0.3)):
        ov, of = offsets.solidify(v, f, 0.6, side, 0.1)
        assert topology.analyze(ov, of)["watertight"]
        assert (ov[:, 1].min(), ov[:, 1].max()) == pytest.approx((lo, hi), abs=0.01)
        assert topology.volume(ov, of) == pytest.approx(36 * 0.6, rel=0.03)


def bumpy(v, amount=0.05):
    """Ripples like the noise of a scanner, along the normals."""
    f = np.sin(v @ np.array([[9.0, 2, 1], [1, 8, 3], [2, 1, 9]]).T).sum(axis=1)
    return f * amount / 3


def test_polish_hides_scan_ripples_but_not_the_fit(scan):
    v, f, (_, _, labels, teeth, _) = scan
    one = [next(t.label for t in teeth if t.side == 1 and t.position == 1)]
    surf = segmentation.Surface(v, f)
    rough = v + surf.n * bumpy(v)[:, None]
    ripple, wall = {}, {}
    for polish in (0.0, 0.35):
        r = shell.build_shell(rough, f, labels, one, shell.ShellParams(pitch=0.16, polish=polish, undercut=1.0))
        c = v[labels == one[0]].mean(axis=0)
        face = (r.labels == 0) & (np.abs(r.v[:, 1] - 4.5) < 1.5) & (np.abs(r.v[:, 0] - c[0]) < 2) & (r.v[:, 2] > c[2] + 1)
        even = shell.build_shell(v, f, labels, one, shell.ShellParams(pitch=0.16, polish=polish, undercut=1.0))
        near = shell.Nearest(even.v, even.f, 0.1)
        _, tri, bary = near.query(r.v[face])
        out = r.v[face] - near.interpolate(near.v, tri, bary)
        ripple[polish] = np.einsum("ij,ij->i", out, near.interpolate(near.n, tri, bary)).std()
        wall[polish] = r.report
    assert ripple[0.35] < 0.6 * ripple[0.0]
    assert wall[0.35]["wall_min"] > 0.8 - 0.07
    assert wall[0.35]["clearance_typical"] == pytest.approx(wall[0.0]["clearance_typical"], abs=0.003)


def test_groove_thins_only_the_front_between_teeth(scan):
    v, f, (_, _, labels, teeth, _) = scan
    pair = [t.label for t in teeth if t.position == 1]
    plain, cut = (shell.build_shell(v, f, labels, pair, shell.ShellParams(pitch=0.16, groove=g)) for g in (0.0, 0.3))
    assert cut.report["pieces"] == 1 and cut.report["wall_min"] > 0.4
    depth = distance(cut.v, cut.f, plain.v[plain.labels == 0])
    p = plain.v[plain.labels == 0]
    mid = np.median(v[np.isin(labels, pair)][:, 2])
    front = (np.abs(p[:, 0]) < 0.3) & (p[:, 2] > mid) & (p[:, 1] > 3) & (p[:, 1] < 6)
    back = (np.abs(p[:, 0]) < 0.3) & (p[:, 2] < mid) & (p[:, 1] > 3) & (p[:, 1] < 6)
    away = np.abs(p[:, 0]) > 2
    assert 0.12 < depth[front].max() < 0.35
    assert depth[back].max() < 0.05 and depth[away].max() < 0.02

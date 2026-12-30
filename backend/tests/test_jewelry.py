"""Stones, seats, prongs and letters measured on shapes whose size is known."""
import manifold3d as m3
import numpy as np
import pytest
from scipy.spatial.distance import pdist

from backend.geometry import gems, jewelry, lettering, pave, solid, topology
from backend.geometry.charts import Chart
from backend.geometry.gems import Gem, ProngShape, Seat
from backend.tests.test_api import client, matrix, run, shape  # noqa: F401

GEM, SEAT = Gem(), Seat()
ONE = {"objects": [{"name": "Metal"}]}


def mesh(s, size=0.25):
    v, f = solid.from_solid(s.refine_to_length(size))
    return v.astype(float), f


@pytest.fixture(scope="module")
def ball():
    return mesh(m3.Manifold.sphere(5, 160))


@pytest.fixture(scope="module")
def plate():
    """20 x 20 mm, 1.4 mm thick, its top at z = 0."""
    return mesh(m3.Manifold.cube([20, 20, 1.4], True).translate([0, 0, -0.7]), 0.4)


def cap(v, f, height):
    return f[(v[f][:, :, 2] > height).all(axis=1)]


def rows(p, n, d, last=0.0):
    p = np.atleast_2d(p)
    return np.c_[p, np.broadcast_to(n, p.shape), np.full(len(p), d), np.full(len(p), last)]


def test_chart_keeps_distances_and_never_mirrors(ball):
    v, f = mesh(m3.Manifold.cylinder(20, 5, 5, 200, True).rotate([-90, 0, 0]))
    c = Chart(v, f[(v[f][:, :, 2] > 1.5).all(1) & (np.abs(v[f][:, :, 1]) < 4).all(1)])
    q = np.random.default_rng(1).uniform(-2.5, 2.5, (200, 2))
    a, n = c.lift(q)
    assert np.allclose(np.hypot(a[:, 0], a[:, 2]), 5, atol=0.01)             # on the surface
    for step in ([0.4, 0], [0, 0.4]):
        assert np.allclose(np.linalg.norm(c.lift(q + step)[0] - a, axis=1), 0.4, atol=0.003)
    right, up = c.lift(q + [0.4, 0])[0] - a, c.lift(q + [0, 0.4])[0] - a
    assert (np.einsum("ij,ij->i", np.cross(right, up), n) > 0.15).all()      # not mirrored
    assert (up[:, 1] > 0.39).all()
    s = Chart(ball[0], cap(*ball, 3))
    assert s.flipped == 0 and np.percentile(s.stretch, 95) < 0.12            # a ball cannot be flat without stretch


def test_gem_has_the_measured_size():
    for g in (GEM, Gem(table=0.75, crown=0.1, girdle=0.02, pavilion=0.4)):
        v, f = g.mesh(1.3)
        a = topology.analyze(v, f)
        assert a["watertight"] and not a["inside_out"]
        assert a["size"] == pytest.approx([1.3, 1.3, 1.3 * g.height], abs=1e-6)


@pytest.mark.parametrize("d", [0.8, 1.0, 1.3, 2.0])
def test_seat_holds_the_stone_and_frees_its_point(d):
    depth = SEAT.girdle_depth(d, GEM)
    cut = SEAT.cutter(d, GEM, depth)
    stone = solid.to_solid(*GEM.mesh(d))
    assert (stone - cut).volume() < 0.003 * stone.volume()                   # goes in
    assert (stone.translate([0, 0, -0.02]) - cut).volume() > 0.0004 * d      # but no deeper: it rests on the bearing
    assert (stone.translate([0.04, 0, 0]) - cut).volume() > 1e-4             # and does not slide
    o = SEAT.profile(d, GEM, depth)
    assert o[-1, 0] * 2 == pytest.approx(d + 0.05) and o[0, 1] <= -d * (GEM.girdle / 2 + GEM.pavilion) - 0.05
    # the lower part keeps its clearance to the pavilion
    r = np.linspace(0, d / 2 - SEAT.bearing - 0.05, 20)
    z = -d * GEM.girdle / 2 - d * GEM.pavilion * (1 - r / (d / 2))
    assert gems.outside_distance(o, np.stack([r, z], 1)).max() < -SEAT.clearance + 0.005


def test_check_measures_the_metal_that_is_left(plate):
    v, f = plate
    d = 1.3
    deep = SEAT.girdle_depth(d, GEM) - SEAT.profile(d, GEM, 1)[0, 1]
    s = rows([[0, 0, 0], [5, 0, 0], [5 + 1.35 + 0.2, 0, 0], [9.5, 6, 0]], [0, 0, 1], d)
    c = jewelry.check(jewelry.Metal(v, f), s, GEM, SEAT)
    assert c["left"][0] == pytest.approx(1.4 - deep, abs=0.01) and c["wall"][0] == pytest.approx(1.4, abs=0.02)
    assert c["between"][1] == pytest.approx(0.2, abs=0.01) and c["between"][2] == pytest.approx(0.2, abs=0.01)
    assert c["left"][3] < 0                                                 # too close to the edge
    r = jewelry.verdict(c, SEAT, GEM)
    assert r["wall_needed"] == pytest.approx(deep + SEAT.floor, abs=1e-6) and r["through"] == 1
    # an individual height moves the seat with it
    up = s[:1].copy()
    up[0, 7] = 0.2
    assert jewelry.check(jewelry.Metal(v, f), up, GEM, SEAT)["left"][0] == pytest.approx(1.6 - deep, abs=0.01)


def test_seats_are_cut_with_the_right_volume(plate):
    v, f = plate
    s = rows([[0, 0, 0], [3, 0, 0]], [0, 0, 1], 1.3)
    nv, nf, r = jewelry.build(v, f, s, [], [], GEM, SEAT, ProngShape())
    a = topology.analyze(nv, nf)
    o = SEAT.profile(1.3, GEM, SEAT.girdle_depth(1.3, GEM))
    one = abs(sum(np.pi / 3 * (z2 - z1) * (r1 * r1 + r1 * r2 + r2 * r2) for (r1, z1), (r2, z2) in zip(o[:-1], o[1:])))
    assert a["watertight"] and r["pieces"] == 1
    assert r["volume_before"] - r["volume"] == pytest.approx(2 * one, rel=0.01)
    # a hole goes right through; without one the back stays closed
    assert a["volume"] == pytest.approx(r["volume"], rel=1e-5)
    genus = lambda x: 1 - (len(x[0]) - len(x[1]) / 2) / 2
    assert genus((nv, nf)) == 0
    hv, hf, _ = jewelry.build(v, f, s, [], [], GEM, Seat(hole=0.5), ProngShape())
    assert genus((hv, hf)) == 2


def test_prongs_are_real_metal(plate):
    v, f = plate
    p = rows([[0, 0, 0], [2, 0, 0]], [0, 0, 1], 0.4, 0.3)
    for kind in ("round", "taper"):
        shape_ = ProngShape(shape=kind)
        nv, nf, r = jewelry.build(v, f, [], p, [], GEM, SEAT, shape_)
        assert topology.analyze(nv, nf)["watertight"] and nv[:, 2].max() == pytest.approx(0.3, abs=1e-5)
        o = shape_.outline(0.4, 0.3)
        o = o[o[:, 1] >= 0]
        one = sum(np.pi / 3 * (z2 - z1) * (r1 * r1 + r1 * r2 + r2 * r2) for (r1, z1), (r2, z2) in zip(o[:-1], o[1:]))
        assert r["volume"] - r["volume_before"] == pytest.approx(2 * one, rel=0.03)


@pytest.mark.parametrize("pattern", ["grid", "pave", "rows", "outline"])
def test_filled_stones_keep_their_distance(ball, pattern):
    v, f = ball
    area = cap(v, f, 2.6)
    d = 1.0
    p, n, chart = pave.fill(v, area, d, GEM, SEAT, 0.2, pattern)
    pitch = 2 * SEAT.radius(d) + SEAT.metal
    g = p - n * SEAT.girdle_depth(d, GEM)
    assert np.allclose(np.linalg.norm(p, axis=1), 5, atol=0.02)               # on the ball
    assert (np.einsum("ij,ij->i", p / 5, n) > 0.995).all()                    # upright
    assert pdist(g).min() > pitch - 0.006
    edge = 5 * (np.arccos(2.6 / 5) - np.arccos(p[:, 2] / 5))
    assert edge.min() > SEAT.radius(d) + 0.2 - 0.25                            # the edge itself follows the triangles
    share = len(p) * pitch ** 2 * np.sqrt(0.75) / (2 * np.pi * 5 * (5 - 2.6))
    assert share > {"grid": 0.5, "pave": 0.62, "rows": 0.5, "outline": 0.58}[pattern]
    c = jewelry.check(jewelry.Metal(v, f), np.c_[p, n, np.full(len(p), d), np.zeros(len(p))], GEM, SEAT)
    assert c["between"].min() > SEAT.metal - 0.02


def test_filling_keeps_off_other_stones(ball):
    v, f = ball
    other = np.array([[0, 0, 5.0]])
    g = other * (1 - SEAT.girdle_depth(2, GEM) / 5)
    p, n, _ = pave.fill(v, cap(v, f, 2.6), 1.0, GEM, SEAT, 0.2, "pave", stay=(g, [2.0]))
    near = np.linalg.norm(p - n * SEAT.girdle_depth(1, GEM) - g, axis=1).min()
    assert near > SEAT.radius(1) + SEAT.radius(2) + SEAT.metal - 0.01


def test_raised_text_has_the_right_size(plate):
    v, f = plate
    item = dict(kind="text", text="HI", size=3, spacing=0, height=0.2, raised=True, even=0, p=[1, -2, 0], n=[0, 0, 1], up=[0, 1, 0])
    font = lettering.Font("backend/assets/fonts/Montserrat.ttf")
    r = lettering.place(v, f, None, item, "backend/assets/fonts/Montserrat.ttf")
    pts = np.vstack([solid.from_solid(x.solid)[0] for x in r.letters])
    assert np.ptp(pts[:, 1]) == pytest.approx(3, abs=0.02) and pts[:, 2].max() == pytest.approx(0.2, abs=1e-4)
    assert pts.mean(axis=0)[:2] == pytest.approx([1, -2], abs=0.15)
    flat = sum(s.area() for _, s, _ in lettering.text_outlines(font, "HI", 3))
    nv, nf, rep = jewelry.build(v, f, [], [], [(x.solid, True) for x in r.letters], GEM, SEAT, ProngShape())
    assert rep["volume"] - rep["volume_before"] == pytest.approx(0.2 * flat, rel=0.01)
    cut = lettering.place(v, f, None, {**item, "raised": False}, "backend/assets/fonts/Montserrat.ttf")
    _, _, rep = jewelry.build(v, f, [], [], [(x.solid, False) for x in cut.letters], GEM, SEAT, ProngShape())
    assert rep["volume_before"] - rep["volume"] == pytest.approx(0.2 * flat, rel=0.01)


def test_text_bends_with_a_ball_without_distortion(ball):
    v, f = ball
    item = dict(kind="text", text="LOVE", size=1.5, spacing=0.1, height=0.3, raised=True, even=0.3, p=[0, 0, 5], n=[0, 0, 1], up=[0, 1, 0])
    r = lettering.place(v, f, None, item, "backend/assets/fonts/Anton.ttf")
    assert r.stretch < 0.06
    first, last = (solid.from_solid(r.letters[k].solid)[0] for k in (0, -1))
    assert first[:, 0].mean() < 0 < last[:, 0].mean()                         # reads from left to right from outside
    for x in r.letters:
        q = solid.from_solid(x.solid)[0]
        assert np.linalg.norm(q, axis=1).max() == pytest.approx(5.3, abs=0.02)  # the same height everywhere
        assert topology.analyze(*solid.from_solid(x.solid))["watertight"]
    with pytest.raises(lettering.LetteringError, match="past the edge"):
        lettering.place(v, f, None, {**item, "size": 9}, "backend/assets/fonts/Anton.ttf")


def test_single_letters_can_be_moved(plate):
    v, f = plate
    item = dict(kind="text", text="AB", size=2, height=0.3, p=[0, 0, 0], n=[0, 0, 1], up=[0, 1, 0], even=0)
    at = lambda i: [solid.from_solid(x.solid)[0].mean(axis=0) for x in lettering.place(v, f, None, i, "backend/assets/fonts/Anton.ttf").letters]
    a, b = at(item), at({**item, "letters": {"1": {"dx": 0.5, "dy": 1, "turn": 0}}})
    assert np.allclose(a[0], b[0], atol=1e-3) and np.allclose(b[1] - a[1], [0.5, 1, 0], atol=0.02)
    turned = at({**item, "angle": 90})
    assert turned[1][1] > turned[0][1] + 0.5                                  # 90 degrees to the left


def test_thin_strokes_are_measured():
    bar = lambda w: m3.CrossSection.square([4, w], True)
    assert lettering.thinnest(bar(0.2)) == pytest.approx(0.2, rel=0.1)
    assert lettering.thinnest(bar(1) + bar(0.15).translate([3, 0])) == pytest.approx(0.15, rel=0.15)
    assert lettering.thinnest(bar(1)) == pytest.approx(1, rel=0.1)


def test_svg_and_pictures_become_outlines():
    svg = b"""<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='50'/>
      <circle cx='50' cy='25' r='10' fill='white'/><g transform='translate(0 80)'><path d='M0 0H100' stroke='black' stroke-width='10' fill='none'/></g></svg>"""
    s = lettering.logo_shape(lettering.svg_outlines(svg), 8.5)                  # 85 units high
    b = s.bounds()
    assert b[3] - b[1] == pytest.approx(8.5, abs=0.01) and b[2] - b[0] == pytest.approx(11, abs=0.02)
    assert s.area() == pytest.approx(50 - np.pi + 10 + np.pi / 4, abs=0.1)
    assert s.to_polygons()[0].shape[1] == 2 and (s ^ m3.CrossSection.square([20, 2], False).translate([-10, 2])).area() > 15  # y up
    ink = np.zeros((60, 90))
    ink[10:50, 10:30] = 1
    p = lettering.logo_shape(lettering.image_outlines(ink), 4)
    assert p.area() == pytest.approx(8, rel=0.05)
    for bad in (b"no svg", b"<svg xmlns='http://www.w3.org/2000/svg'><text>hi</text></svg>"):
        with pytest.raises(lettering.LetteringError):
            lettering.svg_outlines(bad)


def test_all_bundled_fonts_work():
    from backend.fonts import BUNDLED, FontStore
    fonts = FontStore("/nowhere")._scan("bundled")
    assert len(fonts) == 8
    for x in fonts:
        assert (BUNDLED / x["id"].split(":")[1].replace(".ttf", "-OFL.txt")).exists()
        assert len(lettering.text_outlines(lettering.Font(str(BUNDLED / x["id"].split(":")[1])), "Grand Couer 13&", 2)) == 13


# ---- through the API ------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def grill(client):  # noqa: F811
    _, a = run(client, "sample_arch", {})
    m, out = run(client, "segment", {**ONE, "params": {"arch": "lower"}}, a)
    scan = {**a, "labels0": out["labels0"]}
    teeth = [t["label"] for t in m["teeth"] if t["fdi"] in (31, 41)]
    _, g = run(client, "grill_shell", {**ONE, "params": {"teeth": teeth, "pitch": 0.2, "thickness": 1.3, "auto_direction": True}}, scan, 120)
    return scan, g


def test_a_grid_has_straight_rows_and_columns(ball):
    v, f = ball
    v = v * 4                                                                   # nearly flat, 20 mm radius
    area = cap(v / 4, f, 4.85)
    p, n, d, _, rep = pave.cover(v, area, [1.3, 1.2, 1.1, 1.0, 0.9, 0.8], GEM, SEAT, 0.2, "grid")
    big, pitch = p[d == 1.3], 2 * SEAT.radius(1.3) + SEAT.metal
    assert len(big) > 12 and (d < 1.3).any() and rep["bare"] < 1.6              # smaller ones only finish the rows
    k = np.linalg.norm(big[:, :2], axis=1).argmin()
    w = big[np.linalg.norm(big - big[k], axis=1) < 1.2 * pitch] - big[k]        # the four neighbours of the middle stone
    assert len(w) == 5
    turn = np.degrees(np.arctan2(w[:, 1], w[:, 0]))[np.linalg.norm(w, axis=1) > 0.1]
    assert np.abs((turn + 45) % 90 - 45).max() < 10
    for axis in (0, 1):                                                         # every row and column is a clear line
        x = np.sort(big[:, axis])
        assert (np.diff(x) > 0.5 * pitch).sum() == len(np.unique(np.round((x - x[0]) / pitch))) - 1


def test_a_grill_is_filled_and_cut(client, grill):  # noqa: F811
    scan, g = grill
    # move the grill away from its own origin, as the interface does
    c = g["v0"].mean(axis=0)
    local = {"v0": (g["v0"] - c).astype(np.float32), "f0": g["f0"], "labels0": g["labels0"]}
    two = {"objects": [{"name": "Grill", "matrix": matrix(*c.tolist())}, {"name": "Scan"}]}
    params = {"area": "teeth", "diameter": 1.3, "pattern": "pave", "margin": 0.2}
    m, r = run(client, "stone_fill", {**two, "params": params}, {**local, "v1": scan["v0"], "f1": scan["f0"], "labels1": scan["labels0"]}, 120)
    assert r is not None, m
    s = r["stones"].reshape(-1, 6)
    assert m["areas"] == 2 and len(s) > 20 and (s[:, 5] > 0.2).all()
    x = s[:, 0] + c[0]
    assert (np.abs(x) > 0.6).all() and (x > 0).sum() > 8 and (x < 0).sum() > 8     # none in the groove between the teeth
    assert (r["sizes"] == np.float32(1.3)).all()
    stones = np.c_[s, r["sizes"], np.zeros(len(s))].astype(np.float32)
    middle = s[np.linalg.norm(s[:, :3] - np.median(s[x > 0, :3], axis=0), axis=1).argmin()]       # text on the front, not on a corner
    v, ch = run(client, "stone_check", ONE, {**local, "stones": stones})
    assert v["stones"] == len(s) == len(ch["left"]) and v["close"] == 0 and v["wall_typical"] == pytest.approx(1.3, abs=0.12)
    out, cut = run(client, "set_jewelry", {**ONE, "params": {"items": [
        dict(kind="text", text="G", font="bundled:Anton.ttf", size=1, height=0.2, raised=False, p=middle[:3].tolist(), n=middle[3:].tolist())]}},
        {**local, "stones": stones, "prongs": np.c_[s[:3], np.full(3, 0.4), np.full(3, 0.2)].astype(np.float32)}, 120)
    assert out["report"]["watertight"] and out["report"]["pieces"] == 1 and out["report"]["stones"] == len(s)
    fitting = [topology.area(x["v0"], x["f0"][(x["labels0"][x["f0"]] == 1).all(axis=1)]) for x in (g, cut)]
    assert fitting[1] == pytest.approx(fitting[0], rel=0.06)                       # the fitting surface is still known
    # filling once more replaces the stones instead of adding to them
    m, r = run(client, "stone_fill", {**two, "params": params}, {**local, "stones": stones, "v1": scan["v0"], "f1": scan["f0"], "labels1": scan["labels0"]}, 120)
    assert len(r["gone"]) == len(s)


def test_other_ways_to_fill_and_errors(client):  # noqa: F811
    c = shape(client, kind="cube", width=10, height=10, depth=10)
    m, r = run(client, "stone_fill", {**ONE, "params": {"area": "spot", "spot": [0, 0, 5], "diameter": 1.5}}, c)
    s = r["stones"].reshape(-1, 6)
    assert len(s) >= 25 and np.allclose(s[:, 2], 5, atol=1e-3) and np.allclose(s[:, 5], 1, atol=0.02)
    line = np.stack([np.linspace(-4, 4, 50), np.zeros(50), np.full(50, 5)], 1).astype(np.float32)
    _, r = run(client, "stone_row", {**ONE, "params": {"diameter": 1.0}}, {**c, "curve": line})
    x = np.sort(r["stones"].reshape(-1, 6)[:, 0])
    assert len(x) == 7 and x[0] == pytest.approx(-4, abs=0.05) and np.ptp(np.diff(x)) < 0.06
    for params, word in (({"area": "mask"}, "Mask"), ({"area": "spot", "spot": [0, 0, 5], "diameter": 9.9}, "does not fit"),
                         ({"area": "spot", "spot": [0, 0, 5], "seat": {"rise": 99}}, "Rise")):
        bad, _ = run(client, "stone_fill", {**ONE, "params": params}, c)
        assert word in bad["error"], bad
    bad, _ = run(client, "set_jewelry", ONE, c)
    assert "first" in bad["error"]
    item = dict(kind="text", text="A", font="bundled:../x", size=3, p=[0, 0, 5], n=[0, 0, 1])
    bad, _ = run(client, "lettering", {**ONE, "params": {"item": item}}, c)
    assert "font" in bad["error"]
    m, r = run(client, "lettering", {**ONE, "params": {"item": {**item, "font": "bundled:Anton.ttf"}}}, c)
    assert m["letters"][0]["name"] == "A" and m["wall"] is None and r["v0"][:, 1].min() == pytest.approx(-1.5, abs=0.05)


def test_fonts_api(client):  # noqa: F811
    from backend.fonts import BUNDLED
    names = {x["id"] for x in client.get("/api/fonts").json()["fonts"]}
    assert "bundled:Anton.ttf" in names
    r = client.put("/api/fonts/My%20Font.ttf", content=(BUNDLED / "Rye.ttf").read_bytes())
    assert r.json() == {"id": "own:My Font.ttf", "name": "Rye", "source": "own"}
    c = shape(client, kind="cube", width=10, height=10, depth=10)
    m, r = run(client, "lettering", {**ONE, "params": {"item": dict(kind="text", text="A", font="own:My Font.ttf", size=3, p=[0, 0, 5], n=[0, 0, 1])}}, c)
    assert r is not None, m
    assert client.put("/api/fonts/bad.ttf", content=b"nope").status_code == 400
    assert client.put("/api/fonts/bad.exe", content=b"nope").status_code == 400


def test_small_stones_fill_what_the_big_ones_leave(ball):
    v, f = ball
    area = cap(v, f, 2.6)
    sizes = [1.3, 1.2, 1.1, 1.0, 0.9, 0.8]
    p, n, d, chart, look = pave.cover(v, area, sizes, GEM, SEAT, 0.1)
    one = pave.cover(v, area, [1.3], GEM, SEAT, 0.1)
    assert {1.3, 0.8} <= set(np.round(d, 2)) <= set(sizes) and len(p) > len(one[0])
    assert look["covered"] > one[4]["covered"] and look["bare"] < 0.8 + SEAT.extra + 2 * SEAT.metal + 0.02   # no spot left for another stone
    g = p - n * np.array([SEAT.girdle_depth(x, GEM) for x in d])[:, None]
    gap = np.linalg.norm(g[:, None] - g, axis=2) - [[SEAT.radius(a) + SEAT.radius(b) for a in d] for b in d]
    assert gap[~np.eye(len(d), dtype=bool)].min() > SEAT.metal - 0.01


def test_chart_goes_there_and_back(client, grill):  # noqa: F811
    scan, g = grill
    two = {"objects": [{"name": "Grill"}, {"name": "Scan"}]}
    m, r = run(client, "stone_chart", {**two, "params": {"area": "teeth"}}, {**g, "v1": scan["v0"], "f1": scan["f0"], "labels1": scan["labels0"]}, 60)
    assert r is not None, m
    assert len(m["areas"]) == 2
    for i, a in enumerate(m["areas"]):
        p, n, k = r[f"p{i}"].reshape(*a["size"], 3), r[f"n{i}"].reshape(*a["size"], 3), r[f"m{i}"].reshape(a["size"]) > 0
        assert a["area"] == pytest.approx(k.sum() * a["step"] ** 2, rel=0.05) and a["outline"]
        su, sv = (np.linalg.norm(np.diff(p, axis=x), axis=2) / a["step"] for x in (0, 1))      # distances on the map are distances on the metal
        assert np.median(su[k[1:] & k[:-1]]) == pytest.approx(1, abs=0.05) and np.median(sv[k[:, 1:] & k[:, :-1]]) == pytest.approx(1, abs=0.05)
        assert np.linalg.norm(n[k], axis=1) == pytest.approx(1, abs=1e-3)
        ys = np.where(k, p[..., 1], np.nan)
        assert np.nanmean(ys[:, -k.shape[1] // 3:]) > np.nanmean(ys[:, : k.shape[1] // 3])     # up on the chart is up on the tooth


def test_chart_areas_without_a_scan(client, ball):
    v, f = ball
    m, r = run(client, "stone_chart", {**ONE, "params": {"area": "spot", "spots": [[0, 0, 5], [0.2, 0, 5]]}}, {"v0": v.astype(np.float32), "f0": f.astype(np.uint32)})
    assert r is not None, m
    assert len(m["areas"]) == 1

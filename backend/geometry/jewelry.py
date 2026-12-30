"""Checks a setting against the metal it goes into, and turns it into metal: prongs, beads, seats, letters."""
import manifold3d as m3
import numpy as np
from scipy.spatial import cKDTree

from backend.geometry.intersections import settle
from backend.geometry import gems, sdf, solid, topology
from backend.geometry.gems import SettingError
from backend.geometry.shell import INNER

CRUMB_MM3 = 0.02                 # loose bits smaller than this are cut-off slivers, not parts


def axes(stones):
    """stones: (n, 8) array of surface point, axis, diameter, individual height offset."""
    s = np.asarray(stones, np.float64).reshape(-1, 8)
    n = s[:, 3:6] / np.maximum(np.linalg.norm(s[:, 3:6], axis=1, keepdims=True), 1e-9)
    if not np.isfinite(s).all() or (s[:, 6] < 0.2).any() or (s[:, 6] > 20).any():
        raise SettingError("A stone has an invalid position or size.")
    return s[:, :3], n, s[:, 6], s[:, 7]


class Metal:
    """Dense points on the surface, to measure what is left around a cut."""

    def __init__(self, v, f, labels=None, spacing=0.11):
        self.v, self.f = np.asarray(v, np.float64), f
        self.p, face = sdf.sample_surface(self.v, f, spacing)
        n = topology.face_normals(self.v, f)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-15)
        self.n = n[face]
        self.inner = (labels[f] == INNER).all(axis=1)[face] if labels is not None and len(labels) == len(v) else np.zeros(len(face), bool)
        self.tree = cKDTree(self.p)

    def near(self, p, radius):
        return np.array(self.tree.query_ball_point(p, radius), int)


def check(metal: Metal, stones, gem, seat, neighbours=True, within=1.0):
    """
    For every stone: metal left between its seat and the far side (mm, 0 or less = breaks through),
    metal left to the nearest other seat, wall thickness at the stone, and whether that far side is the fitting surface.
    within: metal farther than this from a seat is not looked at (left stays infinite).
    """
    p, n, d, lift = axes(stones)
    count = len(p)
    left, between = np.full(count, np.inf), np.full(count, np.inf)
    wall, inside = np.full(count, np.inf), np.zeros(count, bool)
    depth = np.array([seat.girdle_depth(x, gem) for x in d]) - lift
    girdle = p - n * depth[:, None]
    outlines = {}
    for i in range(count):
        # the cut up to the surface; what sticks out of the metal cuts nothing
        o = outlines[i] = seat.profile(d[i], gem, max(depth[i], -0.0))
        reach = max(seat.radius(d[i]), -o[0, 1]) + within
        k = metal.near(girdle[i], reach)
        # the far side of the wall, and sides of the metal next to the stone
        k = k[metal.n[k] @ n[i] < 0.5]
        q = metal.p[k] - girdle[i]
        z = q @ n[i]
        r = np.linalg.norm(q - z[:, None] * n[i], axis=1)
        ok = z < depth[i] - 0.02
        k, z, r = k[ok], z[ok], r[ok]
        if not len(k):
            continue
        s = gems.outside_distance(o, np.stack([r, z], 1))
        m = s.argmin()
        # how far the cut comes out on the other side counts as negative metal
        left[i], inside[i] = s[m], metal.inner[k[m]]
        under = r < 0.35
        if under.any():
            wall[i] = depth[i] - z[under].max()
    # stones next to each other
    big = np.array([seat.radius(x) for x in d]) if count else np.zeros(0)
    pairs = cKDTree(girdle).query_pairs(2 * big.max() + 1.0, output_type="ndarray") if count > 1 and neighbours else np.zeros((0, 2), int)
    for i, j in pairs:
        if np.linalg.norm(girdle[i] - girdle[j]) > big[i] + big[j] + 0.6:
            continue
        gap = min(_gap(outlines[i], girdle[i], n[i], outlines[j], girdle[j], n[j]),
                  _gap(outlines[j], girdle[j], n[j], outlines[i], girdle[i], n[i]))
        between[i], between[j] = min(between[i], gap), min(between[j], gap)
    return dict(left=left, between=between, wall=wall, inner=inside, girdle=girdle, axis=n, depth=depth, d=d)


def _gap(o, c, n, o2, c2, n2, turns=48):
    """Distance from points on the outside of one cut to the other cut."""
    top, low = o[-1], o[-2]
    rings = np.array([top, (top + low) / 2, low, o[-3]])
    side = c2 - c
    side -= side @ n * n
    x = side / max(np.linalg.norm(side), 1e-9)
    y = np.cross(n, x)
    t = np.linspace(-0.6, 0.6, turns)                        # only the side facing the other stone matters
    ring = np.cos(t)[:, None] * x + np.sin(t)[:, None] * y
    q = (c + rings[:, None, :1] * ring[None] + rings[:, None, 1:2] * n).reshape(-1, 3) - c2
    z = q @ n2
    return float(gems.outside_distance(o2, np.stack([np.linalg.norm(q - z[:, None] * n2, axis=1), z], 1)).min())


def verdict(c, seat, gem):
    """Counts and a plain description of what is wrong."""
    left, between = c["left"], c["between"]
    through, thin = left <= 0.005, (left > 0.005) & (left < seat.floor - 0.005)
    close = between < seat.metal - 0.02
    r = {"stones": len(left), "through": int(through.sum()), "thin": int(thin.sum()), "close": int(close.sum()),
         "through_inner": int((through & c["inner"]).sum()), "overlap": int((between <= 0).sum()),
         "left_min": _finite(left.min()) if len(left) else None, "between_min": _finite(between.min()) if len(left) else None,
         "wall_typical": _finite(np.median(c["wall"])) if len(left) else None}
    low = np.isfinite(left) & (left < seat.floor - 0.005)
    r["missing"] = float(seat.floor - left[low].min()) if low.any() else 0.0
    # wall that a stone of this size and height needs
    if len(left):
        d = float(np.median(c["d"]))
        o = seat.profile(d, gem, 1)
        r["wall_needed"] = float(np.median(c["depth"]) - o[0, 1] + seat.floor)
    return r


def _finite(x):
    return float(x) if np.isfinite(x) else None


def build(v, f, stones, prongs, letters, gem, seat, prong_shape, labels=None, name="Object", progress=lambda x, m="": None):
    """
    Join prongs and raised letters with the metal, then cut the seats and the engraved letters.
    prongs: (n, 8) surface point, axis, diameter, height. letters: [(solid, raised)].
    Returns v, f, report.
    """
    base = solid.to_solid(v, f, name)
    before = base.volume()
    progress(0.1, "Making the prongs")
    metal = None
    adds = [s for s, raised in letters if raised]
    q = np.asarray(prongs, np.float64).reshape(-1, 8)
    if len(q) and (not np.isfinite(q).all() or (q[:, 6] < 0.05).any() or (q[:, 7] < 0).any()):
        raise SettingError("A prong has an invalid position or size.")
    for x in q:
        adds.append(prong_shape.solid(x[6], x[7]).transform(gems.frame(x[:3], x[3:6])))
    body = m3.Manifold.batch_boolean([base] + adds, m3.OpType.Add) if adds else base
    p, n, d, lift = axes(stones)
    progress(0.35, "Making the seats")
    cuts = [s for s, raised in letters if not raised]
    cache = {}
    for i in range(len(p)):
        depth = seat.girdle_depth(d[i], gem) - lift[i]
        back = 0.0
        if seat.hole > 0:
            metal = metal or Metal(v, f, labels, 0.1)
            back = _to_far_side(metal, p[i], n[i], seat.hole / 2) + 0.3
        metal = metal or Metal(v, f, labels, 0.1)
        over = max(1.5, 1.2 * d[i])
        over = round(min(over, max(0.05, 0.5 * _to_facing(metal, p[i], n[i], seat.radius(d[i]) + 0.1, over + 0.5))), 2)
        key = (round(d[i], 4), round(depth, 4), round(back, 1), over)
        if key not in cache:
            cache[key] = seat.cutter(d[i], gem, depth, over=over, back=back)
        cuts.append(cache[key].transform(gems.frame(p[i] - n[i] * depth, n[i])))
    progress(0.5, "Cutting")
    if cuts:
        body = body - m3.Manifold.batch_boolean(cuts, m3.OpType.Add)
    if body.is_empty():
        raise SettingError("Nothing would be left of the metal.")
    progress(0.85, "Checking the result")
    parts = body.decompose()
    crumbs = [x for x in parts if x.volume() < CRUMB_MM3]
    keep = [x for x in parts if x.volume() >= CRUMB_MM3]
    if crumbs and keep:
        body = m3.Manifold.compose(keep) if hasattr(m3.Manifold, "compose") else m3.Manifold.batch_boolean(keep, m3.OpType.Add)
    nv, nf = solid.from_solid(body.simplify(0.001))                 # without the slivers along the cuts
    progress(0.9, "Checking for crossings")
    nv, _ = settle(nv, nf)
    return nv, nf, {"volume_before": before, "volume": body.volume(), "pieces": len(keep), "crumbs": len(crumbs),
                    "pieces_before": len(base.decompose())}


def _to_facing(metal, p, n, r, reach):
    """Room above a stone up to metal that faces it, such as the next tooth across a groove; the drill stops before it."""
    k = metal.near(p, reach + r)
    k = k[metal.n[k] @ n < -0.1]
    q = metal.p[k] - p
    z = q @ n
    ok = (np.linalg.norm(q - z[:, None] * n, axis=1) < r) & (z > 0.02) & (z < reach)
    return float(z[ok].min()) if ok.any() else np.inf


def _to_far_side(metal, p, n, r):
    k = metal.near(p, 8)
    k = k[metal.n[k] @ n < -0.2]
    q = metal.p[k] - p
    z = q @ n
    ok = (np.linalg.norm(q - z[:, None] * n, axis=1) < max(r, 0.2)) & (z < 0)
    return float(-z[ok].min()) if ok.any() else 3.0

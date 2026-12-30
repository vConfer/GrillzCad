"""
Designs for single teeth of a grill: open faces, windows, bars, textures and fangs.

Every design is laid out in millimetres on the flat map of the tooth (charts.py), so frames keep
their width on the curved metal and shapes keep their proportions. Windows are cut straight through
the wall, only as deep as the wall is there, so the back of the cap stays whole. Textures go into the
metal, never out of it, and stop where they would leave less than `floor` mm of wall.
"""
from contextlib import contextmanager

import manifold3d as m3
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import jewelry, pave, refine, solid, topology
from backend.geometry.charts import Chart, ChartError, largest_piece
from backend.geometry.intersections import settle
from backend.geometry.segmentation import Surface
from backend.geometry.shell import CUT, INNER

FACES = ("plain", "open", "shape", "bars", "texture")
SHAPES = ("oval", "round", "heart", "star", "diamond", "cross", "drop")
TEXTURES = ("diamond", "hammered", "nugget", "fluted")
LEAN = 0.3                                                    # how far round the side of a tooth its front reaches


class DesignError(ValueError):
    pass


@contextmanager
def _about(teeth, key):
    """Say which tooth an error is about."""
    try:
        yield
    except (DesignError, ChartError) as e:
        name = teeth[key].get("name")
        raise DesignError(f"Tooth {name}: {e}" if name else str(e)) from None


def spec_of(raw):
    """A design with every value in its range."""
    num = lambda k, d, lo, hi: float(np.clip(float(raw.get(k, d) if raw.get(k) is not None else d), lo, hi))
    pick = lambda k, among: raw.get(k) if raw.get(k) in among else among[0]
    return dict(name=str(raw.get("name") or "")[:20], face=pick("face", FACES), frame=num("frame", 1.2, 0.3, 5), corner=num("corner", 1.0, 0, 4), soft=num("soft", 0.15, 0, 0.5),
                shape=pick("shape", SHAPES), size=num("size", 100, 15, 100), turn=num("turn", 0, -360, 360), dx=num("dx", 0, -8, 8), dy=num("dy", 0, -8, 8),
                bars=int(num("bars", 2, 1, 12)), bar=num("bar", 0.8, 0.3, 4), angle=num("angle", 0, -180, 180), cross=bool(raw.get("cross")),
                texture=pick("texture", TEXTURES), depth=num("depth", 0.25, 0.03, 1), scale=num("scale", 1.2, 0.4, 6), rim=num("rim", 0.3, 0, 3),
                fang=num("fang", 0, 0, 8), sharp=num("sharp", 1.3, 0.7, 3), seed=int(num("seed", 1, 0, 1e6)))


# ---- flat shapes --------------------------------------------------------------------------------
def outline(kind, n=240):
    """A closed outline about 1 high, centred, y up, counterclockwise."""
    t = np.arange(n) * 2 * np.pi / n
    c, s = np.cos(t), np.sin(t)
    if kind == "round":
        q = np.stack([c, s], 1)
    elif kind == "oval":
        q = np.stack([0.7 * c, s], 1)
    elif kind == "heart":
        q = np.stack([16 * s ** 3, 13 * c - 5 * np.cos(2 * t) - 2 * np.cos(3 * t) - np.cos(4 * t)], 1)[::-1]
    elif kind == "drop":
        q = np.stack([np.sin(t) * np.sin(t / 2) ** 1.4 * 0.62, np.cos(t)], 1)[::-1]
    else:
        if kind == "star":
            a = np.pi / 2 + np.arange(10) * np.pi / 5
            r = np.where(np.arange(10) % 2, 0.46, 1.0)
            k = np.stack([r * np.cos(a), r * np.sin(a)], 1)
        elif kind == "diamond":
            k = np.array([[0, 1], [-0.68, 0], [0, -1], [0.68, 0]], float)
        else:                                                 # cross, longer below
            w = 0.2
            k = np.array([[w, 1], [-w, 1], [-w, 0.5], [-0.66, 0.5], [-0.66, 0.1], [-w, 0.1], [-w, -1], [w, -1], [w, 0.1], [0.66, 0.1], [0.66, 0.5], [w, 0.5]])
        m = n // len(k)
        q = np.concatenate([k[i] + (k[(i + 1) % len(k)] - k[i]) * (np.arange(m) / m)[:, None] for i in range(len(k))])
    lo, hi = q.min(axis=0), q.max(axis=0)
    return (q - (lo + hi) / 2) / (hi - lo).max()


def _polygons(field, level, chart):
    """Outlines of the part of a chart picture above `level`, in mm."""
    from skimage.measure import find_contours
    lines = [chart.lo + q[:-1] * chart.pitch for q in find_contours(np.pad(field, 1, constant_values=field.min() - 1), level) if len(q) > 12]
    return m3.CrossSection.even_odd([q - chart.pitch for q in lines]) if lines else m3.CrossSection()


def opening(chart, s):
    """The front of the tooth inside a frame of even width, with round corners and a calm outline."""
    inside = chart.edge_distance() - s["frame"]
    if inside.max() < 0.5:
        raise DesignError(f"A frame of {s['frame']:.1f} mm leaves no room for an opening on this tooth.")
    r = min(s["corner"], 0.8 * float(inside.max()))
    if r > 0.05:                                              # what a disc of radius r can reach
        far = ndimage.distance_transform_edt(~(inside > r)) * chart.pitch
        inside = r - far
    calm = ndimage.gaussian_filter(np.clip(inside, -2, 2), 0.35 / chart.pitch)
    shape = _polygons(calm, 0.0, chart)
    parts = sorted(shape.decompose(), key=lambda x: -x.area())
    if not parts or parts[0].area() < 0.8:
        raise DesignError(f"A frame of {s['frame']:.1f} mm leaves no room for an opening on this tooth.")
    # the edge of a scanned tooth wanders; the opening should not
    q = np.asarray(max(parts[0].to_polygons(), key=lambda x: np.ptp(np.asarray(x), axis=0).max()))
    at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([q, q[:1]]), axis=0), axis=1))]
    step = 0.05
    n = int(at[-1] / step)
    q = np.stack([np.interp(np.arange(n) * at[-1] / n, at, np.r_[q[:, k], q[0, k]]) for k in range(2)], 1)
    wide = min(0.9, 0.09 * at[-1]) / step
    calm = ndimage.gaussian_filter1d(q, wide, axis=0, mode="wrap")
    calm = 2 * calm - ndimage.gaussian_filter1d(calm, wide, axis=0, mode="wrap")          # without shrinking it
    room = chart.look(chart.edge_distance(), calm)
    short = s["frame"] - room.min()                           # the frame stays at least nearly as wide as asked for
    shape = m3.CrossSection.non_zero([calm])
    if short > 0.15:
        shape = shape.offset(-(short - 0.15), m3.JoinType.Round, 2, 48)
    if shape.is_empty() or shape.area() < 0.8:
        raise DesignError(f"A frame of {s['frame']:.1f} mm leaves no room for an opening on this tooth.")
    return max(shape.decompose(), key=lambda x: x.area())


def window(chart, s):
    """The flat shape that is cut out of one tooth."""
    if s["face"] == "shape":
        q = outline(s["shape"])
        a = np.radians(s["turn"])
        q = q @ np.array([[np.cos(a), np.sin(a)], [-np.sin(a), np.cos(a)]])
        room = chart.edge_distance() - s["frame"]
        spots = np.argwhere(chart.mask)
        middle = chart.lo + spots.mean(axis=0) * chart.pitch + [s["dx"], s["dy"]]
        fits = lambda k: bool((chart.look(room, middle + q * k) >= 0).all()) and bool((chart.look(room, middle + q * k * 0.5) >= 0).all())
        lo, hi = 0.0, 40.0
        for _ in range(24):
            k = (lo + hi) / 2
            lo, hi = (k, hi) if fits(k) else (lo, k)
        k = lo * s["size"] / 100
        if k < 0.8:
            raise DesignError(f"This shape does not fit here with a frame of {s['frame']:.1f} mm. Move it back or make the frame narrower.")
        shape = m3.CrossSection.non_zero([middle + q * k])
        r = min(0.12, 0.04 * k)
        return shape.offset(-r, m3.JoinType.Round, 2, 32).offset(2 * r, m3.JoinType.Round, 2, 32).offset(-r, m3.JoinType.Round, 2, 32)
    shape = opening(chart, s)
    if s["face"] == "bars":
        b = shape.bounds()
        mid, size = np.array([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]), float(np.hypot(b[2] - b[0], b[3] - b[1]))
        for turn in (s["angle"], s["angle"] + 90) if s["cross"] else (s["angle"],):
            a = np.radians(turn)
            along = np.array([-np.sin(a), np.cos(a)])         # angle 0: upright bars side by side
            over = np.array([np.cos(a), np.sin(a)])
            ends = np.vstack(shape.to_polygons()) @ over
            lo, hi = ends.min(), ends.max()
            free = (hi - lo - s["bars"] * s["bar"]) / (s["bars"] + 1)
            if free < 0.4:
                raise DesignError(f"{s['bars']} bars of {s['bar']:.1f} mm do not fit beside each other on this tooth.")
            for i in range(s["bars"]):
                c = over * (lo + (i + 1) * free + (i + 0.5) * s["bar"]) + along * (mid @ along)
                w, l = over * s["bar"] / 2, along * size
                shape = shape - m3.CrossSection.non_zero([np.array([c - w - l, c + w - l, c + w + l, c - w + l])])
        r = 0.12
        shape = shape.offset(-r, m3.JoinType.Round, 2, 32).offset(r, m3.JoinType.Round, 2, 32)
        parts = [x for x in shape.decompose() if x.area() > 0.25]
        if not parts:
            raise DesignError("These bars leave nothing open.")
        shape = m3.CrossSection.batch_boolean(parts, m3.OpType.Add)
    return shape


# ---- through the wall ----------------------------------------------------------------------------
def walls(metal, chart, step=0.4, most=5.0):
    """Wall thickness below every pixel of a chart, in mm: along the direction into the metal, to where it ends."""
    k = max(1, int(round(step / chart.pitch)))
    p, n = chart.p[::k, ::k].reshape(-1, 3), chart.n[::k, ::k].reshape(-1, 3)
    out = np.full(len(p), np.nan)
    left = np.flatnonzero(chart.mask[::k, ::k].ravel())
    for deep in np.arange(0.3, most, 0.4):                    # step into the metal until its other side is met
        if not len(left):
            break
        found = metal.tree.query_ball_point(p[left] - n[left] * deep, 0.38, workers=-1)
        for i, at in zip(left, found):
            at = np.asarray(at, int)
            at = at[metal.n[at] @ n[i] < -0.2]
            q = metal.p[at] - p[i]
            z = q @ n[i]
            z = z[(np.linalg.norm(q - z[:, None] * n[i], axis=1) < 0.3) & (z < -0.05)]
            if len(z):
                out[i] = -z.max()
        left = left[np.isnan(out[left])]
    a = out.reshape(chart.p[::k, ::k].shape[:2])
    if not np.isfinite(a).any():
        return np.full(chart.mask.shape, np.nan)
    a = a[tuple(ndimage.distance_transform_edt(~np.isfinite(a), return_distances=False, return_indices=True))]
    x = np.stack(np.meshgrid(*[np.arange(m) / k for m in chart.mask.shape], indexing="ij"))
    return ndimage.map_coordinates(a, x, order=1, mode="nearest")


def cutter(chart, shape, wall, soft):
    """The solid that takes a flat shape out of the wall. soft: radius of the rounded edge at the front."""
    detail = 0.18
    lines = []
    for q in shape.to_polygons():                             # corners stay, long sides get points
        q = np.asarray(q)
        e = np.roll(q, -1, axis=0) - q
        m = np.maximum(1, np.ceil(np.linalg.norm(e, axis=1) / detail)).astype(int)
        lines.append(np.concatenate([q[i] + e[i] * (np.arange(m[i]) / m[i])[:, None] for i in range(len(q))]))
    shape = m3.CrossSection.even_odd(lines)
    deep = ndimage.maximum_filter(np.minimum(wall, 4.0), int(0.6 / chart.pitch)) + 0.35
    deep = ndimage.gaussian_filter(deep, 0.4 / chart.pitch)
    levels = np.r_[np.linspace(0, 1, 5), 1 + np.arange(1, 7) / 6, 3.0]      # bottom .. start of the rounding .. surface .. above
    s = shape.extrude(len(levels) - 1.0, len(levels) - 2).refine_to_length(0.6)
    # signed distance to the outline, to widen the cut towards the front
    pts = np.vstack(lines)
    lo, hi = pts.min(axis=0) - 1.5, pts.max(axis=0) + 1.5
    pitch = 0.05
    from skimage.draw import polygon2mask
    size = np.ceil((hi - lo) / pitch).astype(int)
    solid_ = np.zeros(size, bool)
    for q in lines:
        solid_ ^= polygon2mask(size, (q - lo) / pitch)
    away = (ndimage.distance_transform_edt(~solid_) - ndimage.distance_transform_edt(solid_)) * pitch
    away = ndimage.gaussian_filter(away, 1.0)
    grad = np.stack(np.gradient(away, pitch), -1)

    def bend(q):
        z = np.interp(q[:, 2], np.arange(len(levels)), levels)
        uv = q[:, :2].copy()
        d = chart.look(deep, uv)
        r = soft
        # height over the surface: the rounding is a quarter circle that ends in the surface
        h = np.where(z <= 1, -d + z * (d - r), np.where(z <= 2, -r + (z - 1) * r, (z - 2) * 0.8))
        if r > 0:
            x = np.clip(h + r, 0, r)
            wide = r - np.sqrt(np.maximum(r * r - x * x, 0)) + np.where(h > 0, 0.02, 0)
            c = ((uv - lo) / pitch).T
            g = np.stack([ndimage.map_coordinates(grad[..., k], c, order=1, mode="nearest") for k in range(2)], 1)
            g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-6)
            near = np.exp(-np.abs(ndimage.map_coordinates(away, c, order=1, mode="nearest")) / 0.4)
            uv += g * (wide * near)[:, None]
        p, n = chart.lift(uv)
        return p + n * h[:, None]
    out = s.warp_batch(bend)
    if out.is_empty() or out.volume() <= 0:
        raise DesignError("This opening could not be shaped on the surface.")
    return out


# ---- on the surface -------------------------------------------------------------------------------
def relief(kind, uv, size, seed=1):
    """Depth of a texture from 0 (top) to 1 at points in mm."""
    saw = lambda x: np.abs((x / size) % 1 - 0.5) * 2          # 0 on the ridge, 1 in the groove
    if kind == "diamond":                                     # crossing V cuts leave four-sided points
        a, b = (uv[:, 0] + uv[:, 1]) / np.sqrt(2), (uv[:, 0] - uv[:, 1]) / np.sqrt(2)
        return np.maximum(saw(a), saw(b))
    if kind == "fluted":                                      # round ribs from gum to edge
        return 1 - np.abs(np.cos(np.pi * uv[:, 0] / size))
    g = np.random.default_rng(seed)
    lo, hi = uv.min(axis=0) - 2 * size, uv.max(axis=0) + 2 * size
    x, y = np.meshgrid(np.arange(lo[0], hi[0], size), np.arange(lo[1], hi[1], size * 0.866))
    x[1::2] += size / 2
    seeds = np.stack([x.ravel(), y.ravel()], 1) + g.uniform(-0.3, 0.3, (x.size, 2)) * size
    d, k = cKDTree(seeds).query(uv, k=min(7, len(seeds)))
    if kind == "hammered":                                    # shallow round dents that cut into each other
        reach = g.uniform(0.8, 1.05, len(seeds)) * size
        return np.clip(1 - (d / reach[k]) ** 2, 0, 1).max(axis=1)
    reach, tall = g.uniform(0.55, 1.0, len(seeds)) * size, g.uniform(0.55, 1.0, len(seeds))       # lumps of different size and height
    return 1 - (tall[k] * np.sqrt(np.clip(1 - (d / reach[k]) ** 2, 0, 1))).max(axis=1)


def _refine(v, f, labels, chosen, target):
    """Split the triangles around the chosen vertices until their edges are short enough."""
    mask = chosen.astype(float)
    lab = labels
    for _ in range(6):
        t = v[f]
        long = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > target
        sel = (mask[f] > 0.5).all(axis=1) & long
        if not sel.any() or len(f) > 3_000_000:
            break
        n = len(v)
        inner = (lab == INNER).astype(float) if lab is not None else None
        both = np.stack([mask, inner if inner is not None else mask], 1)
        v, f, both = refine.refine_faces(v, f, sel, both)
        mask = both[:, 0]
        if lab is not None:
            lab = np.r_[lab, np.where(both[n:, 1] > 0.99, INNER, 0)]
    return v, f, lab, mask


def grow_fang(world, f, labels, near, t, out, length, sharp):
    """Draw the biting edge of one tooth out to a point. World coordinates, biting edge up. Returns how far each vertex moves up."""
    free = (labels != INNER) if labels is not None else np.ones(len(world), bool)
    own = near == t
    y = world[:, 1]
    top = np.percentile(y[own & free], 99.5)
    crown = own & free & (y > top - 1.2)
    if crown.sum() < 20:
        raise DesignError("The biting edge of this tooth is not covered, so it cannot carry a fang.")
    side = np.array([-out[2], 0, out[0]])
    side /= max(np.linalg.norm(side), 1e-9)
    ahead = np.array([side[2], 0, -side[0]])
    body = world[own & free & (y > top - 4)]
    a, b = body @ side, body @ ahead
    c = world[crown] @ ahead
    ca, ra = (a.min() + a.max()) / 2, max(0.8, 0.97 * np.ptp(a) / 2)
    cb, rb = (c.min() + c.max()) / 2, max(0.8, np.ptp(b) / 2)
    r = np.sqrt(((world @ side - ca) / ra) ** 2 + ((world @ ahead - cb) / rb) ** 2 + 0.05 ** 2)
    rise = np.clip(1 - r, 0, 1) ** sharp / (1 - 0.05) ** sharp
    step = np.clip((y - (top - 3.0)) / 3.0, 0, 1)
    return np.where(own & free, length * rise * step * step * (3 - 2 * step), 0.0)


def apply(v, f, labels, matrix, teeth, areas_of, floor=0.3, progress=lambda x, m="": None):
    """
    teeth: {key: design}. areas_of(v, f, labels, lean): {key: faces} on the mesh as it is at that moment, with an
    attribute-free helper `near` for fangs: areas_of.near(world) -> tooth of every vertex, areas_of.out(key) -> way outwards.
    Returns v, f, labels and a report with one entry per tooth.
    """
    teeth = {k: spec_of(s) for k, s in teeth.items()}
    report = {k: {"face": s["face"], "fang": s["fang"]} for k, s in teeth.items()}
    up = matrix[:3, :3].T @ [0, 1.0, 0]
    v = np.asarray(v, float)
    f = np.asarray(f, np.int64)
    fangs = [k for k, s in teeth.items() if s["fang"] > 0]
    if fangs:
        progress(0.1, "Drawing out the fangs")
        if getattr(areas_of, "near", None) is None:
            raise DesignError("Fangs need a grill that was made from a scan with marked teeth.")
        world = solid.apply_matrix(matrix, v)
        near = areas_of.near(world)
        free = labels != INNER if labels is not None else np.ones(len(v), bool)
        tops = np.zeros(len(v), bool)
        for k in fangs:
            own = (near == k) & free
            if own.any():
                tops |= own & (world[:, 1] > world[own, 1].max() - 3.5)
        v, f, labels, _ = _refine(v, f, labels, tops, 0.13)
        world = solid.apply_matrix(matrix, v)
        near = areas_of.near(world)
        lift = np.zeros(len(v))
        for k in fangs:
            with _about(teeth, k):
                lift = np.maximum(lift, grow_fang(world, f, labels, near, k, areas_of.out(k), teeth[k]["fang"], teeth[k]["sharp"]))
            report[k]["longer"] = float(lift[near == k].max())
        v = v + lift[:, None] * up
    rough = [k for k, s in teeth.items() if s["face"] == "texture"]
    if rough:
        progress(0.3, "Working the textures in")
        areas = areas_of(v, f, labels, LEAN)
        chosen = np.zeros(len(v), bool)
        for k in rough:
            chosen[areas.get(k, np.zeros((0, 3), int)).ravel()] = True
        v, f, labels, _ = _refine(v, f, labels, chosen, float(np.clip(min(teeth[k]["scale"] for k in rough) / 12, 0.06, 0.14)))
        areas = areas_of(v, f, labels, LEAN)
        metal = jewelry.Metal(v, f, labels, 0.2)
        move = np.zeros_like(v)
        for k in rough:
            s = teeth[k]
            with _about(teeth, k):
                chart = _chart(v, areas, k, up)
            chart.tidy(0.3)
            wall = walls(metal, chart)
            uv = chart.uv
            fade = np.clip((chart.look(chart.edge_distance(), uv) - s["rim"]) / 0.35, 0, 1)
            most = np.clip(np.nan_to_num(chart.look(wall, uv), nan=9.0) - floor, 0, None)
            _, n = chart.lift(uv)
            down = np.minimum(relief(s["texture"], uv, s["scale"], s["seed"]) * s["depth"], most) * fade * fade * (3 - 2 * fade)
            move[chart.used] = -n * down[:, None]
            report[k].update(deepest=float(down.max()), limited=bool((relief(s["texture"], uv, s["scale"], s["seed"]) * s["depth"] > most + 0.01)[fade > 0.9].mean() > 0.002))
        v = v + move
    cut = [k for k, s in teeth.items() if s["face"] in ("open", "shape", "bars")]
    if cut:
        areas = areas_of(v, f, labels, LEAN)
        metal = jewelry.Metal(v, f, labels, 0.2)
        tools = []
        for i, k in enumerate(cut):
            progress(0.4 + 0.4 * i / len(cut), f"Cutting the openings, {i + 1} of {len(cut)}")
            with _about(teeth, k):
                chart = _chart(v, areas, k, up)
            chart.tidy(0.3)
            chart.calm_normals(1.2)
            with _about(teeth, k):
                shape = window(chart, teeth[k])
            wall = walls(metal, chart)
            if not np.isfinite(wall).any():
                raise DesignError("This metal is solid, without a fitting surface behind the front, so nothing can be opened.")
            tools.append(cutter(chart, shape, wall, teeth[k]["soft"]))
            q = np.vstack(shape.to_polygons())
            report[k].update(open_mm2=float(shape.area()), frame=float(chart.look(chart.edge_distance(), q).min()))
        progress(0.85, "Cutting")
        body = solid.to_solid(v, f)
        done = body - m3.Manifold.batch_boolean(tools, m3.OpType.Add)
        rv, _ = solid.from_solid(done)                        # only what was there before keeps its label
        d, j = cKDTree(v).query(rv, workers=-1)
        raw = np.where(d < 2e-3, 0 if labels is None else labels[j], CUT)
        # without the slivers along the cuts; that moves points a little, so the labels were taken before it
        parts = sorted(done.simplify(1e-4).decompose(), key=lambda x: -x.volume())
        big = [x for x in parts if x.volume() > 0.4]
        if not big:
            raise DesignError("Nothing would be left of this grill.")
        nv, nf = solid.from_solid(m3.Manifold.batch_boolean(big, m3.OpType.Add) if len(big) > 1 else big[0])
        labels = raw[cKDTree(rv).query(nv, workers=-1)[1]]
        nv, _ = settle(nv, nf)
        v, f = nv, nf
    return v, f, labels, report


def _chart(v, areas, key, up):
    a = areas.get(key)
    if a is None or len(a) < 9:
        raise DesignError("One of the chosen teeth has no free front any more.")
    try:
        c = Chart(v, largest_piece(a), up)
    except ChartError as e:
        raise DesignError(str(e)) from None
    if c.flipped > 0.02:
        raise DesignError("The front of one of the chosen teeth is too strongly curved for a design.")
    return c

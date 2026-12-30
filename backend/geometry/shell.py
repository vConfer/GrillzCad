"""
Grill shells built from distance fields around the teeth.

  inner surface = tooth surface moved out by the clearance, with undercuts filled
                  along the insertion direction
  outer surface = inner surface moved out by the wall thickness
  edge          = a line on the teeth at a chosen distance from the gum line

Nothing is scaled and no vertices are pushed along normals, so the wall stays even
over curved teeth and the result cannot fold into itself between teeth.
"""
from dataclasses import dataclass, field as dc_field

import numpy as np
import scipy.sparse as sp
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import creases, refine, repair, sdf, topology
from backend.geometry.segmentation import Surface

INNER, RIM = 1, 2          # vertex labels of the result; 0 is the free outer surface
CUT = 3                    # the walls of openings cut through the front, see designs.py


class ShellError(ValueError):
    pass


@dataclass
class ShellParams:
    thickness: float = 0.8          # wall
    clearance: float = 0.05         # room between tooth and metal
    gum_margin: float = 0.4         # edge above the gum line; negative covers gum
    front: float = 1.0              # share of the crown height covered, from the biting edge
    back: float = 1.0
    edge_open: float = 0.0          # mm left free around the biting edge, 0 = covered
    side_margin: float = 0.0        # mm kept free from neighbouring teeth that are not covered
    connected: bool = True
    connector: float = 1.0          # metal thickness where two teeth meet
    edge_style: str = "round"       # round | chamfer | square
    edge_size: float = 0.35
    polish: float = 0.3             # mm; bumps of the scan smaller than this do not show on the outside
    groove: float = 0.3             # mm deep, cut into the front where two covered teeth meet; the back stays solid
    groove_width: float = 0.4
    border_width: float = 0.0       # raised rim along the edge
    border_height: float = 0.0
    direction: tuple = (0.0, 1.0, 0.0)   # the way the grill comes off
    undercut: float = 0.1           # mm the grill may grip below the widest part of a tooth
    pitch: float = 0.12

    def check(self):
        limits = dict(thickness=(0.2, 5), clearance=(0, 1), gum_margin=(-3, 6), front=(0, 1), back=(0, 1),
                      edge_open=(0, 6), side_margin=(0, 3), connector=(0.2, 5), edge_size=(0, 2), polish=(0, 0.5), groove=(0, 1), groove_width=(0.1, 3),
                      border_width=(0, 5), border_height=(0, 2), undercut=(0, 3), pitch=(0.04, 0.5))
        for k, (lo, hi) in limits.items():
            x = getattr(self, k)
            if not (np.isfinite(x) and lo <= x <= hi):
                raise ShellError(f"{k.replace('_', ' ').capitalize()} must be between {lo:g} and {hi:g}.")
        if self.thickness < 3 * self.pitch:
            raise ShellError(f"A {self.thickness:g} mm wall needs a detail of {self.thickness / 3:.2f} mm or finer.")
        if not np.linalg.norm(self.direction) > 0:
            raise ShellError("The insertion direction is not valid.")
        return self


@dataclass
class ShellResult:
    v: np.ndarray
    f: np.ndarray
    labels: np.ndarray
    report: dict = dc_field(default_factory=dict)


def _smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ---- coverage ------------------------------------------------------------------------------
def _crop(v, f, labels, selected, reach):
    """The covered teeth and everything within `reach` mm, fine enough to carry a smooth edge line."""
    core = v[np.isin(labels, selected)]
    if len(core) < 10:
        raise ShellError("The selected teeth contain no surface.")
    lo, hi = core.min(axis=0) - reach, core.max(axis=0) + reach
    box = np.all((v >= lo) & (v <= hi), axis=1)
    near = np.zeros(len(v), bool)
    at = np.flatnonzero(box)
    near[at] = cKDTree(core).query(v[at], distance_upper_bound=reach, workers=-1)[0] < np.inf
    keep = near[f].any(axis=1)
    used, inv = np.unique(f[keep], return_inverse=True)
    v, f, labels = v[used].astype(np.float64), inv.reshape(-1, 3), labels[used]
    old = cKDTree(v)
    old_labels = labels
    for _ in range(6):
        t = v[f]
        long = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > 0.5
        if not long.any() or len(f) > 1_500_000:
            break
        v, f, _ = refine.refine_faces(v, f, long)
        v = v.astype(np.float64)
    if len(v) != len(labels):
        labels = old_labels[old.query(v, workers=-1)[1]]
    return v, f, labels


def _border_points(surf, a, b, even=0.35):
    """
    The line between vertex set a and vertex set b: the middles of the mesh edges that join
    them, evened out over about `even` mm so that the line does not follow the triangles.
    """
    cross = (a[surf.i] & b[surf.j]) | (b[surf.i] & a[surf.j])
    points = (surf.v[surf.i[cross]] + surf.v[surf.j[cross]]) / 2
    if len(points) < 3:
        return points
    count = len(surf.v)
    keys = surf.i[cross] * count + surf.j[cross]                     # sorted: Surface lists its edges in order
    f = surf.f[a[surf.f].any(axis=1) & b[surf.f].any(axis=1)]
    lo, hi = np.minimum(f, np.roll(f, -1, axis=1)), np.maximum(f, np.roll(f, -1, axis=1))
    key = lo * count + hi
    at = np.minimum(np.searchsorted(keys, key), len(keys) - 1)
    hit = keys[at] == key
    two = hit.sum(axis=1) == 2
    return creases.even_out(points, at[two][hit[two]].reshape(-1, 2), even)


def _distance_to(points, v):
    return cKDTree(points).query(v, workers=-1)[0] if len(points) else np.full(len(v), 99.0)


def _arch_frame(v, labels, order):
    """Front/back direction and crown levels, interpolated along a line through the crown centres."""
    teeth = [k for k in order if (labels == k).any()]
    c, top = [], []
    for k in teeth:
        p = v[labels == k]
        top.append(np.percentile(p[:, 1], 99.5))
        c.append(p[p[:, 1] > top[-1] - 3].mean(axis=0)[[0, 2]])
    return teeth, np.array(c), np.array(top)


def coverage(surf, labels, selected, p: ShellParams, order=None):
    """
    Value per vertex in mm: positive where the grill goes, zero at its edge, and close
    to the distance from the edge nearby. Also returns the distance to the lines where
    two covered teeth meet.
    """
    v = surf.v
    order = list(order) if order is not None else sorted(int(x) for x in np.unique(labels) if x)
    sel = np.isin(labels, selected)
    gum, other = labels == 0, (labels > 0) & ~sel
    g = np.where(sel, 1.0, -1.0) * _distance_to(_border_points(surf, sel, gum), v)
    g = np.where(other, np.minimum(g, -0.01), g) - p.gum_margin
    if other.any():
        d = _distance_to(_border_points(surf, sel, other), v)
        g = np.where(other, np.minimum(g, -d - p.side_margin), np.minimum(g, d - p.side_margin))
    inside = []
    for k in selected:
        a = labels == k
        inside.append(_border_points(surf, a, sel & ~a))
    joints = _distance_to(np.concatenate(inside) if inside else np.zeros((0, 3)), v)
    if not p.connected and len(selected) > 1:
        g = np.minimum(g, joints - 0.1)

    if p.front < 1 or p.back < 1 or p.edge_open > 0:
        teeth, c, top = _arch_frame(v, labels, order)
        q = v[:, [0, 2]]
        if len(teeth) > 1:
            line = np.vstack([c[0] + (c[0] - c[1]), c, c[-1] + (c[-1] - c[-2])])
            level = np.r_[top[0], top, top[-1]]
            d2 = np.full(len(v), np.inf)
            off, crown = np.zeros(len(v)), np.zeros(len(v))
            middle = c.mean(axis=0) - (0, 4.0)
            for a, b, ta, tb in zip(line[:-1], line[1:], level[:-1], level[1:]):
                e = b - a
                t = np.clip(((q - a) @ e) / (e @ e), 0, 1)
                r = q - a - t[:, None] * e
                dd = (r ** 2).sum(axis=1)
                n = np.array([-e[1], e[0]]) / np.linalg.norm(e)
                n = n if n @ ((a + b) / 2 - middle) > 0 else -n
                m = dd < d2
                d2[m], off[m], crown[m] = dd[m], (r[m] @ n), (ta + t[m] * (tb - ta))
        else:
            off, crown = q[:, 1] - c[0, 1], np.full(len(v), top[0])
        depth = crown - v[:, 1]
        height = np.percentile(depth[sel], 97)
        full = 50.0
        reach = lambda share: full if share >= 1 else share * height
        w = _smoothstep(-0.8, 0.8, off)
        g = np.minimum(g, np.where(w > 0.5, reach(p.front), reach(p.back)) - depth)
        if p.edge_open > 0:
            g = np.minimum(g, depth - p.edge_open)
    rounds = int(np.clip(1.5 * (0.35 / np.median(surf.length)) ** 2, 2, 40))
    return surf.smooth(g, rounds), joints


def vertex_gradient(surf, values):
    """Tangential gradient of a per-vertex value (least squares over the edges)."""
    n = len(surf.v)
    dv, d = values[surf.j] - values[surf.i], surf.d
    w = 1 / surf.length ** 2
    a = np.zeros((n, 3, 3))
    b = np.zeros((n, 3))
    for r in range(3):
        x = w * dv * d[:, r]
        b[:, r] = np.bincount(surf.i, x, n) + np.bincount(surf.j, x, n)
        for c in range(3):
            x = w * d[:, r] * d[:, c]
            a[:, r, c] = np.bincount(surf.i, x, n) + np.bincount(surf.j, x, n)
    a += surf.n[:, :, None] * surf.n[:, None, :] * 3 + np.eye(3) * 1e-6    # flat along the normal
    grad = np.linalg.solve(a, b[:, :, None])[:, :, 0]
    grad = surf.smooth(grad, 3)
    return grad / np.maximum(np.linalg.norm(grad, axis=1, keepdims=True), 1)


# ---- distance queries ------------------------------------------------------------------------
class Nearest:
    """Closest point on a triangle mesh, with normals interpolated from the vertices."""

    def __init__(self, v, f, spacing, normals=None):
        self.v, self.f = np.asarray(v, np.float64), f
        self.n = Surface(v, f).n if normals is None else normals
        pts, self.face = sdf.sample_surface(self.v, f, spacing)
        self.spacing = spacing
        self.tree = cKDTree(pts, balanced_tree=False, compact_nodes=False)

    def query(self, p, k=4, limit=np.inf):
        """Unsigned distance, closest point, face, barycentric weights. Points past `limit` get inf."""
        # Far from the surface the closest sample already lies on the closest triangle, give or take microns.
        size = min(k, len(self.face))
        first, one = self.tree.query(p, workers=-1, distance_upper_bound=limit)
        nn = np.full((len(p), size), len(self.face))
        nn[:, 0] = one
        close = np.flatnonzero(first < 6 * self.spacing)
        if size > 1 and len(close):
            nn[close] = self.tree.query(p[close], k=size, workers=-1, distance_upper_bound=limit)[1]
        found = nn[:, 0] < len(self.face)
        best = np.full(len(p), np.inf)
        face = np.zeros(len(p), np.int64)
        bary = np.zeros((len(p), 3))
        idx = np.flatnonzero(found)
        for c in range(nn.shape[1]):
            m = idx[nn[idx, c] < len(self.face)]
            fc = self.face[nn[m, c]]
            b, d = closest_on_triangle(p[m], self.v[self.f[fc]])
            better = d < best[m]
            m = m[better]
            best[m], face[m], bary[m] = d[better], fc[better], b[better]
        return best, face, bary

    def interpolate(self, values, face, bary):
        return np.einsum("ij,ij...->i...", bary, values[self.f[face]])


def closest_on_triangle(p, t):
    """Barycentric weights and distance of the closest point of triangle t[i] to p[i]."""
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    dot = lambda x, y: np.einsum("ij,ij->i", x, y)
    ab, ac, bc = b - a, c - a, c - b
    n = np.cross(ab, ac)
    nn = np.maximum(dot(n, n), 1e-300)
    u, w = dot(np.cross(p - a, ac), n) / nn, dot(np.cross(ab, p - a), n) / nn
    bary = np.stack([1 - u - w, u, w], 1)
    out = (bary < 0).any(axis=1)
    if out.any():
        P, A, B = p[out], a[out], b[out]
        e = [(A, ab[out], 0, 1), (A, ac[out], 0, 2), (B, bc[out], 1, 2)]
        best = np.full(len(P), np.inf)
        res = np.zeros((len(P), 3))
        for o, d, i, j in e:
            s = np.clip(dot(P - o, d) / np.maximum(dot(d, d), 1e-300), 0, 1)
            q = P - o - s[:, None] * d
            dd = dot(q, q)
            m = dd < best
            best[m] = dd[m]
            res[m] = 0
            res[m, i], res[m, j] = 1 - s[m], s[m]
        bary[out] = res
    q = np.einsum("ij,ijk->ik", bary, t)
    return bary, np.linalg.norm(p - q, axis=1)


# ---- shell --------------------------------------------------------------------------------------
def frame_for(direction):
    """Rotation whose third row is the direction, so that the grid's z axis follows it."""
    u = np.asarray(direction, float) / np.linalg.norm(direction)
    x = np.cross([0, 0, 1.0], u) if abs(u[2]) < 0.9 else np.cross([1.0, 0, 0], u)
    x /= np.linalg.norm(x)
    return np.stack([x, np.cross(u, x), u])


def combine_edge(a, b, size, style):
    """Intersection of two distance fields (negative inside) with a shaped edge."""
    if style == "square" or size <= 0:
        return np.maximum(a, b)
    if style == "chamfer":
        return np.maximum(np.maximum(a, b), (a + b + size) / np.sqrt(2))
    return np.minimum(-size, np.maximum(a, b)) + np.hypot(np.maximum(a + size, 0), np.maximum(b + size, 0))


def build_shell(v, f, labels, selected, p: ShellParams, order=None, progress=lambda x, m="": None) -> ShellResult:
    p.check()
    selected = sorted({int(x) for x in selected} & {int(x) for x in np.unique(labels)} - {0})
    if not selected:
        raise ShellError("Select one or more teeth first.")
    wall = max(p.thickness, p.connector if p.connected and len(selected) > 1 else 0) + p.border_height
    progress(0.03, "Collecting the selected teeth")
    mv, mf, ml = _crop(np.asarray(v, np.float64), f, labels, selected, wall + p.clearance + 2.5)
    surf = Surface(mv, mf)
    progress(0.12, "Drawing the edge on the teeth")
    g, joints = coverage(surf, ml, selected, p, order)
    if not (g > 0.2).any():
        raise ShellError("These coverage settings leave nothing to build. Cover more of the teeth.")
    grad = vertex_gradient(surf, g)

    r = frame_for(p.direction)
    rv, rn, rgrad = mv @ r.T, surf.n @ r.T, grad @ r.T
    pitch = p.pitch
    core = rv[g > -0.3]
    reach = wall + p.clearance + max(p.undercut, 0)
    lo, hi = core.min(axis=0) - reach - 4 * pitch - 1.0, core.max(axis=0) + reach + 4 * pitch
    shape = tuple(np.ceil((hi - lo) / pitch).astype(int) + 1)
    if np.prod(shape, dtype=np.int64) > sdf.MAX_VOXELS / 2:
        fit = pitch * (np.prod(shape, dtype=np.float64) / (sdf.MAX_VOXELS / 2)) ** (1 / 3)
        raise ShellError(f"This shell needs a coarser detail setting: {np.ceil(fit * 100) / 100:.2f} mm or more.")

    # -- distance to the scan, positive outside
    progress(0.2, "Measuring the clearance")
    scan = Nearest(rv, mf, pitch, rn)
    band_out, band_in = reach + 3 * pitch, 0.5
    zone = g > -0.3
    if p.gum_margin >= 0:
        zone &= np.isin(ml, selected) | (g > 0)
    zf = mf[zone[mf].all(axis=1)]
    if not len(zf):
        raise ShellError("These coverage settings leave nothing to build. Cover more of the teeth.")
    cover = Nearest(rv, zf, pitch, rn)
    extra = 2.5                                      # how far a filled undercut may push the wall outwards
    around = _near_nodes(cover.tree.data, lo, pitch, shape, band_out + extra)
    nodes = np.argwhere(_near_nodes(scan.tree.data, lo, pitch, shape, band_out) & around)
    d = np.full(shape, np.float32(band_out))
    step = 500_000
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        q = ix * pitch + lo
        dist, face, bary = scan.query(q)
        closest = scan.interpolate(rv, face, bary)
        normal = scan.interpolate(rn, face, bary)
        sign = np.where(np.einsum("ij,ij->i", q - closest, normal) < 0, -1.0, 1.0)
        d[tuple(ix.T)] = np.clip(sign * dist, -band_in, band_out)
        progress(0.2 + 0.25 * min(1, (s + step) / len(nodes)), "Measuring the clearance")
    # The far side of an open scan is not solid: ignore what lies behind the band.

    # -- free space: outside the clearance and not below anything on the way off the teeth
    progress(0.46, "Filling undercuts along the insertion direction")
    above = np.minimum.accumulate(d[:, :, ::-1], axis=2)[:, :, ::-1]
    free = np.minimum(d - p.clearance, above - (p.clearance - p.undercut)).astype(np.float32)
    filled = free < d - p.clearance - 0.5 * pitch
    any_fill = bool(filled.any())

    # -- distance to the covered teeth gives the edge; distance to the inner surface the wall
    # (free space never grows faster than the distance, so nodes beyond the wall can be skipped)
    want = around & (free > -3 * pitch) & (free < wall + 3 * pitch)
    pushed = None
    if any_fill:
        pushed = ndimage.distance_transform_edt(~filled) * pitch < wall + 4 * pitch
        want &= pushed | _near_nodes(cover.tree.data, lo, pitch, shape, band_out)
        iv, if_ = sdf.extract_surface(sdf.Grid(np.where(around, free, np.float32(band_out)), lo, pitch))
        near_fill = pushed[tuple(np.clip(np.round((iv - lo) / pitch).astype(int), 0, np.array(shape) - 1).T)]
        if_ = if_[near_fill[if_].any(axis=1)]
        inner = Nearest(iv, if_, pitch, np.zeros((len(iv), 3))) if len(if_) else None
    nodes = np.argwhere(want)
    apart = [cKDTree(sdf.sample_surface(rv, mf[(ml[mf] == k).all(axis=1)], pitch)[0]) for k in selected] \
        if len(selected) > 1 and (not p.connected or p.groove > 0) else None
    split = np.full(shape, np.float32(-9.0)) if apart else None
    if apart and p.connected:
        middle = mv[ml > 0].mean(axis=0) - (0, 0, 4.0)
        out = (mv - middle) * (1, 0, 1)
        facing = np.einsum("ij,ij->i", surf.n, out) / np.maximum(np.linalg.norm(out, axis=1), 1e-9)
        facing = surf.smooth(facing, int(np.clip(1.5 * (0.8 / np.median(surf.length)) ** 2, 2, 60)))
        frontal = np.zeros(shape, np.float32)
    is_other = np.where((ml > 0) & ~np.isin(ml, selected), 1.0, 0.0)
    edge = np.full(shape, np.float32(2.0))
    outer = np.full(shape, np.float32(wall))
    wall_at = np.full(shape, np.float32(p.thickness))
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        at = tuple(ix.T)
        q = ix * pitch + lo
        _, face, bary = cover.query(q, 2)
        closest = cover.interpolate(rv, face, bary)
        value = cover.interpolate(g, face, bary) \
            + np.einsum("ij,ij->i", q - closest, cover.interpolate(rgrad, face, bary))
        if is_other.any():                           # do not reach round a tooth that is not covered
            _, face2, bary2 = scan.query(q, 1)
            foreign = scan.interpolate(is_other, face2, bary2) > 0.5
            value[foreign] = np.minimum(value[foreign], scan.interpolate(g, face2[foreign], bary2[foreign]))
        if apart:                                    # every tooth gets its own cap, 0.2 mm or more from the next one
            m = np.ones(len(q), bool)
            if p.connected:
                m = cover.interpolate(joints, face, bary) < 2.5
                frontal[at] = _smoothstep(-0.35, 0.05, cover.interpolate(facing, face, bary))
            near2 = np.sort(np.stack([t.query(q[m], workers=-1, distance_upper_bound=6)[0] for t in apart], 1), axis=1)
            split[tuple(ix[m].T)] = np.maximum(near2[:, 0], -9) / 2 - np.minimum(near2[:, 1], 9) / 2
        k = free[at]
        dist = k.astype(np.float64)
        if any_fill and inner is not None:
            m = (k > 0) & pushed[at]
            dist[m] = np.minimum(inner.query(q[m], 3)[0], wall + 1)
        if p.connected and len(selected) > 1:
            wall_at[at] += (p.connector - p.thickness) * (1 - _smoothstep(0.4, 1.8, cover.interpolate(joints, face, bary)))
        outer[at], edge[at] = dist, -value
        progress(0.5 + 0.3 * min(1, (s + step) / len(nodes)), "Building the wall")
    # an even edge line: average the edge field over a quarter of a millimetre, inside its own area only
    sigma = 0.25 / pitch
    weight = ndimage.gaussian_filter(want.astype(np.float32), sigma)
    edge = np.where(want, ndimage.gaussian_filter(np.where(want, np.clip(edge, -4, 4), 0), sigma) / np.maximum(weight, 1e-6),
                    np.float32(2.0)).astype(np.float32)
    if apart and not p.connected:
        edge = np.maximum(edge, split + max(0.1, 0.8 * pitch))
    if p.border_height > 0 and p.border_width > 0:
        wall_at += p.border_height * (1 - _smoothstep(p.border_width - pitch, p.border_width + pitch, -edge))
    outer = np.where(want, outer - wall_at, np.float32(1.0)).astype(np.float32)
    if p.polish > 0:                                 # evens out the outside; the wall gives way by 0.05 mm at most
        lim = 3 * pitch
        even = ndimage.gaussian_filter(np.where(want, np.clip(outer, -lim, lim), np.where(free > 0, lim, -lim))
                                       .astype(np.float32), p.polish / pitch)
        outer = np.where(want, np.minimum(even, outer + 0.05), np.float32(1.0)).astype(np.float32)
    if apart and p.connected and p.groove > 0:       # a round-bottomed groove; at least 0.4 mm of metal stays under it
        calm = 0.2                                   # mm; blurring lowers the crest, half of that is put back
        known = split > -8
        share = ndimage.gaussian_filter(known.astype(np.float32), calm / pitch)
        crest = ndimage.gaussian_filter(np.where(known, np.maximum(split, -2), 0), calm / pitch) / np.maximum(share, 1e-6)
        crest = np.where(known, np.minimum(crest + 0.4 * calm, 0), -9)
        frontal = ndimage.gaussian_filter(np.where(known, frontal, 0), 2 * calm / pitch) \
            / np.maximum(ndimage.gaussian_filter(known.astype(np.float32), 2 * calm / pitch), 1e-6)
        across = np.clip(1 + crest / max(p.groove_width / 2, pitch), 0, 1)
        outer = np.where(want, outer + min(p.groove, max(p.connector - 0.4, 0)) * frontal * across * across * (3 - 2 * across), outer)
    shaped = combine_edge(outer, edge, min(p.edge_size, 0.95 * p.thickness), p.edge_style)
    body = np.where(want, np.maximum(shaped, -free), np.float32(1.0)).astype(np.float32)
    for ax in range(3):                               # nothing touches the wall of the grid, so the solid is closed
        side = [slice(None)] * 3
        side[ax] = [0, -1]
        body[tuple(side)] = 1.0

    progress(0.82, "Checking that it is one piece")
    bridges = _bridge(body, free, pitch, p.connector / 2) if p.connected and len(selected) > 1 else 0
    progress(0.86, "Creating the surface")
    sv, sf = sdf.extract_surface(sdf.Grid(body, lo, pitch))
    if not len(sf):
        raise ShellError("These settings leave nothing to build. Try a thicker wall or more coverage.")
    part = topology.face_components(sf)
    vol = np.bincount(part, topology.signed_volumes(sv, sf))
    keep = vol > max(0.02 * vol.max(), 0.05)
    sv, sf = repair.compact(sv, sf[keep[part]])

    # -- labels and measurements
    progress(0.92, "Measuring the result")
    at = (sv - lo) / pitch
    pick = lambda a: ndimage.map_coordinates(a, at.T, order=1, mode="nearest")
    k, e, o = pick(free), pick(edge), pick(outer)
    lab = np.where(k < 0.35 * pitch, INNER, np.where(e > -max(0.6 * p.edge_size, pitch), RIM, 0)).astype(np.uint8)
    lab = _tidy(sf, lab)
    report = _measure(sv, sf, lab, scan, p, pick(above), e)
    report.update(pieces=int(keep.sum()), bridges=bridges, teeth=len(selected))
    return ShellResult((sv @ r).astype(np.float32), sf, lab, report)


def _near_nodes(points, lo, pitch, shape, band):
    near = np.zeros(shape, bool)
    c = np.round((points - lo) / pitch).astype(np.int64)
    c = c[np.all((c >= 0) & (c < shape), axis=1)]
    near[c[:, 0], c[:, 1], c[:, 2]] = True
    return ndimage.distance_transform_edt(~near) <= band / pitch + 1


def _bridge(body, free, pitch, radius):
    """Join separate pieces with short round bars, clear of the teeth. Returns how many were added."""
    added = 0
    for _ in range(12):
        lab, n = ndimage.label(body < 0)
        size = np.bincount(lab.ravel())[1:]
        big = np.flatnonzero(size > 0.02 * size.max()) + 1 if n else []
        if len(big) < 2:
            break
        largest = size.argmax() + 1
        shell = lambda m: np.argwhere(m & ~ndimage.binary_erosion(m))
        a = shell(lab == largest)
        b = shell(np.isin(lab, [x for x in big if x != largest]))
        dist, j = cKDTree(a).query(b, workers=-1)
        k = dist.argmin()
        if dist[k] * pitch > 8:
            break
        p0, p1 = b[k].astype(float), a[j[k]].astype(float)
        ext = (p1 - p0) / max(np.linalg.norm(p1 - p0), 1e-9) * radius / pitch
        p0, p1 = p0 - ext, p1 + ext
        pad = radius / pitch + 6
        lo = np.maximum(np.floor(np.minimum(p0, p1) - pad), 0).astype(int)
        hi = np.minimum(np.ceil(np.maximum(p0, p1) + pad).astype(int) + 1, body.shape)
        sl = tuple(slice(i, j) for i, j in zip(lo, hi))
        q = np.stack(np.meshgrid(*[np.arange(i, j) for i, j in zip(lo, hi)], indexing="ij"), -1).astype(float)
        e = p1 - p0
        t = np.clip(((q - p0) @ e) / max(e @ e, 1e-9), 0, 1)
        bar = np.linalg.norm(q - p0 - t[..., None] * e, axis=-1) * pitch - radius
        blend, x = 0.4, body[sl]
        h = np.clip(0.5 + 0.5 * (bar - x) / blend, 0, 1)
        joined = np.maximum(bar * (1 - h) + x * h - blend * h * (1 - h), -free[sl])
        if ndimage.label(np.where(lab[sl] > 0, True, joined < 0))[1] == 0:
            break
        body[sl] = np.minimum(x, joined)
        added += 1
    return added


def _tidy(f, labels, rounds=3):
    """Remove single stray labels along the borders of the inner surface."""
    n = len(labels)
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    a = sp.csr_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)) + sp.eye(n)
    for _ in range(rounds):
        one = np.stack([(labels == k).astype(float) for k in range(3)], 1)
        labels = (a @ one).argmax(axis=1).astype(np.uint8)
    return labels


def _measure(v, f, lab, scan, p, closest_on_way, edge_value):
    inner, outer = np.flatnonzero(lab == INNER), np.flatnonzero((lab == 0) & (edge_value < -(p.edge_size + 0.3)))
    out = {"volume_mm3": float(abs(topology.volume(v, f)))}
    if len(inner):
        dist, face, bary = scan.query(v[inner].astype(np.float64))
        out["clearance_min"], out["clearance_typical"] = float(dist.min()), float(np.median(dist))
    if len(inner) and len(outer):
        fi = f[(lab[f] == INNER).all(axis=1)]
        if len(fi):
            t = Nearest(v, fi, p.pitch, np.zeros((len(v), 3))).query(v[outer].astype(np.float64), 3)[0]
            out["wall_min"], out["wall_typical"] = float(np.percentile(t, 0.5)), float(np.median(t))
    # what the metal has to stretch over on its way off the teeth
    out["grip"] = float(max(-closest_on_way.min(), 0.0))
    return out


def best_direction(v, f, labels, selected, start=(0, 1, 0), cone=40.0):
    """Direction within `cone` degrees of `start` that leaves the least undercut surface on the teeth."""
    m = np.isin(labels[f], list(selected)).all(axis=1)
    if not m.any():
        raise ShellError("Select one or more teeth first.")
    n = topology.face_normals(v, f[m])
    r = frame_for(start)
    def score(u):
        s = n @ u.T
        return np.minimum(s + 0.02 * np.linalg.norm(n, axis=1)[:, None], 0).sum(axis=0) * -1
    best = r[2]
    for spread, count in ((cone, 12), (cone / 8, 8), (cone / 40, 6)):
        t = np.tan(np.radians(np.linspace(-spread, spread, 2 * count + 1)))
        a, b = np.meshgrid(t, t)
        rr = frame_for(best)
        u = rr[2] + a.reshape(-1, 1) * rr[0] + b.reshape(-1, 1) * rr[1]
        u /= np.linalg.norm(u, axis=1, keepdims=True)
        u = u[u @ r[2] >= np.cos(np.radians(cone)) - 1e-9]
        tilt = np.degrees(np.arccos(np.clip(u @ r[2], -1, 1)))
        best = u[(score(u) + 1e-3 * tilt).argmin()]
    area = np.linalg.norm(n, axis=1).sum()
    return best, float(score(best[None])[0] / area)

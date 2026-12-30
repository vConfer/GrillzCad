"""
Fit of a grill on a scan: clearance, collisions on the way on and off, undercuts,
wall thickness, and relief of the fitting surface.

Distances run from the points of one mesh to the exact triangles of the other. A
scan is usually open, so inside and outside follow the direction its surface faces,
and nothing counts as inside past the outer border of the scan.
"""
from dataclasses import dataclass

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import refine, sdf, topology
from backend.geometry.segmentation import Surface
from backend.geometry.shell import INNER, RIM, Nearest, closest_on_triangle

NOISE = 0.003             # mm; a smaller depth is rounding, not contact
MAX_TRAVEL = 25.0         # mm along the insertion direction


class FitError(ValueError):
    pass


def unit(u):
    u = np.asarray(u, float).reshape(-1)
    n = np.linalg.norm(u)
    if len(u) != 3 or not np.isfinite(n) or n < 1e-9:
        raise FitError("The insertion direction is not valid.")
    return u / n


class Scan:
    """Signed distance to the part of a scan inside a box: positive in the air, negative inside a tooth."""

    def __init__(self, v, f, lo=None, hi=None, spacing=0.2):
        border = np.zeros(len(v))
        e = topology.build_edges(f)
        border[e.start[e.boundary]] = border[e.end[e.boundary]] = 1
        if lo is not None:
            f = f[np.all((v >= lo) & (v <= hi), axis=1)[f].any(axis=1)]
        self.used, f = np.unique(f, return_inverse=True)
        if not len(self.used):
            raise FitError("The grill is not near the scan. Put it back on the teeth first.")
        self.v, self.f, self.border = np.asarray(v[self.used], np.float64), f.reshape(-1, 3), border[self.used]
        self.n = Surface(self.v, self.f).n
        self.near = Nearest(self.v, self.f, spacing, self.n)

    def query(self, p):
        """Signed distance, and the direction the scan faces at the closest point."""
        out, normal = np.empty(len(p)), np.empty((len(p), 3))
        for s in range(0, len(p), 400_000):
            q = p[s:s + 400_000]
            d, face, bary = self.near.query(q)
            n = self.near.interpolate(self.n, face, bary)
            inside = np.einsum("ij,ij->i", q - self.near.interpolate(self.v, face, bary), n) < 0
            inside &= self.near.interpolate(self.border, face, bary) < 0.999
            out[s:s + len(q)], normal[s:s + len(q)] = np.where(inside, -d, d), n
        return out, normal


def scan_for(gv, v, f, u=None, travel=0.0, margin=3.0):
    """The scan around a grill, and around its way off the teeth."""
    lo, hi = gv.min(axis=0), gv.max(axis=0)
    if u is not None:
        lo, hi = np.minimum(lo, lo + u * travel), np.maximum(hi, hi + u * travel)
    return Scan(v, f, lo - margin, hi + margin)


# ---- way on and off ---------------------------------------------------------------------------------
@dataclass
class Path:
    lifts: np.ndarray       # mm along the direction
    depth: np.ndarray       # [lift, point] mm inside a tooth


def travel_needed(p, sv, u):
    """How far points p have to move along u until no scan surface is left above them."""
    a = np.cross(u, [1, 0, 0] if abs(u[0]) < 0.8 else [0, 1, 0])
    a /= np.linalg.norm(a)
    side = np.stack([a, np.cross(u, a)], 1)
    q, s = np.floor(p @ side).astype(np.int64), np.floor(sv @ side).astype(np.int64)
    lo = np.minimum(q.min(axis=0), s.min(axis=0)) - 1
    size = np.maximum(q.max(axis=0), s.max(axis=0)) - lo + 2
    foot = np.zeros(size, bool)
    foot[tuple((q - lo).T)] = True
    over = ndimage.binary_dilation(foot, np.ones((3, 3)))[tuple((s - lo).T)]
    if not over.any():
        return 1.0
    return float(np.clip((sv[over] @ u).max() - (p @ u).min() + 0.5, 1.0, MAX_TRAVEL))


def lift_steps(travel):
    fine = min(travel, 3.0)
    return np.r_[np.linspace(0, fine, int(np.ceil(fine / 0.1)) + 1),
                 np.linspace(fine, travel, int(np.ceil((travel - fine) / 0.5)) + 1)[1:]]


def sweep(p, scan: Scan, u, lifts, progress=lambda x, m="": None) -> Path:
    """Depth of every point inside the scan while all of them move along u."""
    # A coarse grid of distances tells which points can touch at all; only those are measured exactly.
    lo, hi = p.min(axis=0), p.max(axis=0)
    lo, hi = np.minimum(lo, lo + u * lifts[-1]) - 0.5, np.maximum(hi, hi + u * lifts[-1]) + 0.5
    pitch = max(0.4, (np.prod(hi - lo) / 400_000) ** (1 / 3))
    axes = [np.arange(a, b + pitch, pitch) for a, b in zip(lo, hi)]
    nodes = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    grid = scan.query(nodes)[0].reshape([len(a) for a in axes])
    depth = np.zeros((len(lifts), len(p)), np.float32)
    for i, s in enumerate(lifts):
        q = p + s * u
        rough = ndimage.map_coordinates(grid, ((q - lo) / pitch).T, order=1, mode="nearest")
        near = np.flatnonzero(rough < 0.5 * pitch)
        if len(near):
            d = -scan.query(q[near])[0]
            depth[i, near] = np.where(d > NOISE, d, 0)
        progress((i + 1) / len(lifts), "Taking the grill off")
    return Path(lifts, depth)


def undercuts(v, f, points, u, progress=lambda x, m="": None):
    """
    Undercut depth in mm for the given vertices of a scan: how deep a point that touches the
    tooth there would have to pass through a tooth on its way off along u.
    """
    u = unit(u)
    p = v[points].astype(np.float64)
    # one point per quarter millimetre is plenty for a map
    _, first = np.unique(np.floor(p / 0.25).astype(np.int64), axis=0, return_index=True)
    q = p[first]
    travel = travel_needed(q, v, u)
    scan = scan_for(q, v, f, u, travel)
    deep = sweep(q, scan, u, lift_steps(travel), progress).depth.max(axis=0)
    d, k = cKDTree(q).query(p, k=min(4, len(q)), workers=-1)
    w = 1 / (d.reshape(len(p), -1) + 0.02) ** 2
    return ((w * deep[k.reshape(len(p), -1)]).sum(axis=1) / w.sum(axis=1)).astype(np.float32)


# ---- fitting surface -----------------------------------------------------------------------------
def find_inner(gv, gf, scan: Scan, reach=2.5):
    """Vertices of a grill made elsewhere that face the teeth."""
    surf = Surface(gv, gf)
    d, n = scan.query(surf.v)
    toward = np.einsum("ij,ij->i", surf.n, n)
    x = np.where((np.abs(d) < reach) & (toward < 0), -toward, 0.0)
    inner = surf.smooth(x, 3) > 0.3
    # drop specks: the fitting surface comes in large patches
    fi = np.flatnonzero(inner[gf].all(axis=1))
    out = np.zeros(len(gv), np.uint8)
    if len(fi):
        part = topology.face_components(gf[fi])
        size = np.bincount(part, np.linalg.norm(topology.face_normals(surf.v, gf[fi]), axis=1) / 2)
        out[gf[fi[size[part] > max(1.0, 0.02 * size.max())]]] = INNER
    # the rim: next to the edge of the inside, but not the outside of a thin wall
    is_in = out == INNER
    crosses = is_in[surf.i] != is_in[surf.j]
    line = np.unique(np.r_[surf.i[crosses], surf.j[crosses]])
    line = line[is_in[line]]
    rest = np.flatnonzero(~is_in)
    if len(line) and len(rest):
        d, k = cKDTree(surf.v[line]).query(surf.v[rest], distance_upper_bound=0.4, workers=-1)
        ok = np.isfinite(d)
        rest, k = rest[ok], line[k[ok]]
        out[rest[np.einsum("ij,ij->i", surf.n[rest], _own_normals(surf, is_in)[k]) > -0.5]] = RIM
    return out


def edge_band(v, labels, width=0.5):
    """The rim and what lies next to it. It is rounded on purpose, so its thickness says nothing about the wall."""
    rim = labels == RIM
    if not rim.any():
        return rim
    return rim | np.isfinite(cKDTree(v[rim]).query(v, distance_upper_bound=width, workers=-1)[0])


# ---- wall ----------------------------------------------------------------------------------------
def _directions(n=40):
    k = np.arange(n) + 0.5
    z, a = 1 - 2 * k / n, np.pi * (1 + 5 ** 0.5) * k
    r = np.sqrt(1 - z * z)
    return np.stack([r * np.cos(a), r * np.sin(a), z], 1)


def wall_thickness(v, f, labels=None, reach=6.0, progress=lambda x, m="": None):
    """
    Metal thickness at every vertex: the distance through the metal to the nearest surface that
    faces the other way. Rounded edges therefore do not count as thin. `reach` where nothing is found.
    With labels, a wall runs between the fitting surface and the rest, so that the ridges between two
    teeth, which belong to a thick body, are not taken for thin walls.
    """
    surf = Surface(v, f)
    v, n = surf.v, surf.n
    fn = topology.face_normals(v, f)
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-15)
    pts, face = sdf.sample_surface(v, f, 0.25)
    pn = fn[face].astype(np.float32)
    out = np.full(len(v), float(reach))
    inside = labels == INNER if labels is not None and (labels == INNER).any() else None
    # which surface may lie opposite: for points of the outside or the rim the inside, for points of the inside the outside
    facing = [np.ones(len(f), bool)] if inside is None else [inside[f].all(axis=1), (labels[f] == 0).all(axis=1)]
    dirs = _directions()
    sides = 1 if inside is None else 2
    group = (n @ dirs.T).argmax(axis=1) * sides + (0 if inside is None else inside)
    order = np.argsort(group, kind="stable")
    at = np.searchsorted(group[order], np.arange(len(dirs) * sides + 1))
    for b in range(len(dirs) * sides):
        idx = order[at[b]:at[b + 1]]
        if b % sides == 0:
            opposed = pn @ dirs[b // sides].astype(np.float32) < -0.55
        cand = np.flatnonzero(opposed & facing[b % sides][face]) if len(idx) else idx
        if len(idx) == 0 or len(cand) == 0:
            continue
        tree = cKDTree(pts[cand], balanced_tree=False, compact_nodes=False)
        m = min(6, len(cand))
        # the closest ones may lie across a gap instead of in the metal: then look from deeper inside
        for deeper in (0.0, 0.4, 0.8, 1.6, 3.0):
            if not len(idx):
                break
            nn = tree.query(v[idx] - deeper * n[idx], k=m, workers=-1 if len(idx) > 3000 else 1, distance_upper_bound=reach)[1].reshape(len(idx), m)
            best = np.full(len(idx), np.inf)
            for c in range(m):
                ok = np.flatnonzero(nn[:, c] < len(cand))
                fc = face[cand[nn[ok, c]]]
                bary, dist = closest_on_triangle(v[idx[ok]], v[f[fc]])
                to = np.einsum("ij,ijk->ik", bary, v[f[fc]]) - v[idx[ok]]
                good = (np.einsum("ij,ij->i", fn[fc], n[idx[ok]]) < -0.8) & \
                       (np.einsum("ij,ij->i", to, n[idx[ok]]) < -0.5 * dist)
                best[ok] = np.minimum(best[ok], np.where(good, dist, np.inf))
            hit = np.isfinite(best)
            out[idx[hit]] = np.minimum(best[hit], reach)
            idx = idx[~hit]
        progress((b + 1) / (len(dirs) * sides), "Measuring the wall")
    # On a sharp edge the normal is a mix of two sides and nothing, or something far off, lies opposite.
    # Nothing: take the value from next to it, on the same side.
    for side in (np.ones(len(v), bool),) if inside is None else (inside, ~inside):
        lost, known = np.flatnonzero(side & (out >= reach)), np.flatnonzero(side & (out < reach))
        if len(lost) and len(known):
            d, k = cKDTree(v[known]).query(v[lost], distance_upper_bound=1.0, workers=-1)
            ok = np.isfinite(d)
            out[lost[ok]] = out[known[k[ok]]]
    # Something far off: the middle value of the neighbours on the same side counts, if it is lower.
    same = np.ones(len(surf.i), bool) if inside is None else inside[surf.i] == inside[surf.j]
    i, j = np.r_[surf.i[same], surf.j[same]], np.r_[surf.j[same], surf.i[same]]
    count = np.bincount(i, minlength=len(v))
    first = np.cumsum(count) - count
    for _ in range(2):
        by_vertex = out[j][np.lexsort((out[j], i))]
        some = np.flatnonzero(count)
        out[some] = np.minimum(out[some], by_vertex[first[some] + (count[some] - 1) // 2])
    return out


def vertex_area(v, f):
    a = np.linalg.norm(topology.face_normals(np.asarray(v, float), f), axis=1) / 2
    return np.bincount(f.reshape(-1), np.repeat(a, 3), len(v)) / 3


# ---- relief ------------------------------------------------------------------------------------------
def fine_enough(v, f, labels, where, size=0.35):
    """Split long edges around the marked vertices so that a relief can fade out smoothly."""
    for _ in range(5):
        t = v[f]
        long = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > size
        long &= (where[f] > 0).any(axis=1)
        if not long.any() or len(f) > 3_000_000:
            break
        e = topology.build_edges(f)
        nv, nf, nw = refine.refine_faces(v, f, long, where)
        # a new vertex in the middle of an edge is part of the inside when both ends are
        split = np.zeros(len(e.count), bool)
        split[e.unique_id.reshape(-1, 3)[long].reshape(-1)] = True
        first = np.unique(e.unique_id, return_index=True)[1][split]
        a, b = labels[e.start[first]], labels[e.end[first]]
        labels = np.concatenate([labels, np.where(a == b, a, np.where((a == INNER) | (b == INNER), RIM, 0))]).astype(np.uint8)
        v, f, where = nv.astype(np.float64), nf, nw
    return v, f, labels, where


def _own_normals(surf, inner):
    """Vertex normals that, along the edge of the inside, leave out the faces of the rim."""
    f = surf.f[inner[surf.f].all(axis=1)]
    fn = topology.face_normals(surf.v, f)
    n = np.stack([np.bincount(f.ravel(), np.repeat(fn[:, k], 3), len(surf.v)) for k in range(3)], 1)
    size = np.linalg.norm(n, axis=1, keepdims=True)
    return np.where(size > 1e-12, n / np.maximum(size, 1e-12), surf.n)


def relieve(v, f, labels, amount, min_wall, fade=0.4, progress=lambda x, m="": None):
    """
    Move the inside of a grill into the metal by `amount` mm per vertex, fading out over `fade` mm.
    Returns the new vertices and how far each one moved. Where that would leave less metal than
    `min_wall`, it moves less.
    """
    surf = Surface(v, f)
    inner = labels == INNER
    if not inner.any() or not (amount[inner] > 0).any():
        return surf.v, np.zeros(len(v))
    amount = np.where(inner, amount, 0.0)
    # widen, then blur: the marked area itself keeps its full depth
    src = np.flatnonzero(amount > 0)
    at = np.flatnonzero(inner)
    tree = cKDTree(surf.v[src])
    d, k = tree.query(surf.v[at], k=min(12, len(src)), workers=-1, distance_upper_bound=fade)
    d, k = d.reshape(len(at), -1), k.reshape(len(at), -1)
    ok = k < len(src)
    t = np.clip(1 - np.where(ok, d, fade) / fade, 0, 1)
    near = np.where(ok, amount[src[np.where(ok, k, 0)]] * t * t * (3 - 2 * t), 0).max(axis=1)
    move = np.zeros(len(v))
    move[at] = near
    move = np.where(inner, np.maximum(surf.average @ move, amount), 0)
    progress(0.4, "Keeping the wall")
    room = np.maximum(wall_thickness(surf.v, f, labels) - min_wall, 0)
    for _ in range(2):                                          # no spikes where the wall gets thin
        room = np.minimum(room, surf.average @ room)
    move = np.where(inner, np.minimum(move, room), 0)
    # the rim follows the edge of the inside, so that no step appears there
    push = -_own_normals(surf, inner)
    near_in = np.flatnonzero(inner & (move > 0))
    if len(near_in):
        rest = np.flatnonzero(~inner)
        d, k = cKDTree(surf.v[near_in]).query(surf.v[rest], distance_upper_bound=0.4, workers=-1)
        ok = np.isfinite(d)
        rest, d, k = rest[ok], d[ok], near_in[k[ok]]
        side = np.einsum("ij,ij->i", surf.n[rest], -push[k]) > -0.4   # not the outside of a thin wall
        rest, d, k = rest[side], d[side], k[side]
        move[rest], push[rest] = move[k] * (1 - d / 0.4), push[k]
    return surf.v + push * move[:, None], move


def catching(v, labels, scan, u, lifts, allowed, progress=lambda x, m="": None):
    """How much every inner vertex has to give way so that no more than `allowed` mm grips."""
    at = np.flatnonzero(labels > 0)
    out = np.zeros(len(v))
    out[at] = np.maximum(sweep(v[at], scan, u, lifts, progress).depth.max(axis=0) - allowed, 0)
    return out

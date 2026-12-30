"""
Checks and corrections before a part is printed and cast.

Thin metal and narrow gaps are found with a ball: metal that a ball of the smallest
allowed size cannot reach from inside is too thin, and a gap it cannot enter from
outside is too narrow. Corners and edges are allowed for, so they are not reported.
"""
from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.spatial import cKDTree
from scipy.sparse.csgraph import connected_components

from backend.geometry import sdf, topology
from backend.geometry.fitting import vertex_area, wall_thickness
from backend.geometry.shell import INNER, Surface

MAX_NODES = 45_000_000
OK, WALL, FEATURE, GAP, HANG, ISLAND = range(6)


def _grid(v, pitch, pad):
    lo = v.min(axis=0) - pad - 2 * pitch
    shape = np.ceil((v.max(axis=0) + pad + 2 * pitch - lo) / pitch).astype(int) + 1
    return lo, tuple(int(x) for x in shape)


def fit_pitch(v, wanted, pad):
    """The wanted grid size, or the finest one that memory allows."""
    size = np.ptp(v, axis=0) + 2 * pad
    return max(wanted, float((np.prod(size) / MAX_NODES) ** (1 / 3)))


def out_of_reach(surf, f, radius, inside=True, rounds=60):
    """
    How far every vertex lies beyond a ball of `radius` that stays in the metal (or in the air), in radii, and the
    width of the largest ball met on the way. 0 on a smooth surface, 0.41 on a square edge, 0.73 in a square corner, 99 where no ball gets near.

    A ball centre starts just below the vertex and is pushed away from the nearest surface until the
    ball fits. It never moves by more than half the distance to that surface, so it cannot pass through.
    """
    pts, _ = sdf.sample_surface(surf.v, f, max(radius * 0.35, 0.03))
    tree = cKDTree(pts)
    side = -1.0 if inside else 1.0
    c = surf.v + side * surf.n * radius * 0.15
    out, widest = np.full(len(c), 99.0), np.zeros(len(c))
    at = np.arange(len(c))
    for _ in range(rounds):
        d, k = tree.query(c[at], workers=-1)
        fits = d >= radius * 0.985
        widest[at] = np.maximum(widest[at], d)
        away = np.linalg.norm(c[at] - surf.v[at], axis=1)
        out[at[fits]] = np.maximum(away[fits] / radius - 1, 0)
        go = ~fits & (away < 3 * radius)
        at, d, k = at[go], d[go], k[go]
        if not len(at):
            break
        step = np.minimum(1.02 * radius - d, 0.5 * d)
        c[at] += (c[at] - pts[k]) * (step / np.maximum(d, 1e-9))[:, None]
    return out, 2 * widest


def thin_parts(v, f, min_metal, min_gap, progress=lambda x, m="": None):
    """For metal and for gaps: mask of the vertices that are too thin, and how wide it is there."""
    surf, out = Surface(v, f), []
    for i, size in enumerate((min_metal, min_gap)):
        progress(0.5 * i, "Looking for narrow gaps" if i else "Looking for thin metal")
        # a little smaller than asked, so that a wall of exactly the smallest size passes
        far, wide = out_of_reach(surf, f, size / 2 * 0.985, inside=not i) if size > 0 else (np.zeros(len(v)),) * 2
        out.append((far > 1.0, wide))
    return out


def spots(v, f, codes, sizes, least=0.02, limit=60):
    """Connected places with the same code: [{code, at, area, size}], the worst first."""
    e = topology.build_edges(f)
    first = np.unique(e.unique_id, return_index=True)[1]
    i, j = e.start[first], e.end[first]
    same = (codes[i] == codes[j]) & (codes[i] > 0)
    _, part = connected_components(coo_matrix((np.ones(same.sum(), bool), (i[same], j[same])), (len(v), len(v))), directed=False)
    at = np.flatnonzero(codes)
    if not len(at):
        return []
    _, group = np.unique(part[at], return_inverse=True)
    area = np.bincount(group, vertex_area(v, f)[at])
    out = []
    order = np.argsort(group, kind="stable")
    start = np.searchsorted(group[order], np.arange(len(area) + 1))
    for g in np.argsort(-area):
        if area[g] < least or len(out) >= limit:
            break
        m = at[order[start[g]:start[g + 1]]]
        s = sizes[m]
        s = s[np.isfinite(s)]
        middle = v[m].mean(axis=0)
        out.append({"code": int(codes[m[0]]), "at": v[m[np.linalg.norm(v[m] - middle, axis=1).argmin()]].tolist(), "area": float(area[g]),
                    "size": float(np.percentile(s, 5)) if len(s) else None})
    return out


def at_seats(v, seats, around=0.05, reach=2.5):
    """Vertices in the seat of a stone. There the metal is thinner on purpose and has its own limit."""
    out = np.zeros(len(v), bool)
    tree = cKDTree(v)
    for q in seats:
        p, a, r = q[:3], q[3:6] / np.linalg.norm(q[3:6]), q[6]
        k = np.array(tree.query_ball_point(p, np.hypot(r + around, reach) + 0.1), int)
        d = v[k] - p
        h = d @ a
        out[k[(h < 0.6) & (h > -reach) & (np.linalg.norm(d - h[:, None] * a, axis=1) < r + around)]] = True
    return out


def behind_seats(v, f, seats, wall, slack=0.05, step=0.12):
    """
    Vertices whose metal ends at the seat of a stone: the back of the wall behind a seat, also a little beside
    it, because the shortest way to a seat is a slanted one. A seat may leave less metal than a plain wall.
    """
    n = topology.face_normals(v, f)
    a = v[f]
    middle = a.mean(axis=1)
    pts = []
    tree = cKDTree(middle)
    for q in seats:
        p, axis, r = q[:3], q[3:6] / np.linalg.norm(q[3:6]), q[6]
        k = np.array(tree.query_ball_point(p, 2 * r + 0.5), int)
        if not len(k):
            continue
        d = a[k] - p
        h = d @ axis
        inside = (np.linalg.norm(d - h[..., None] * axis, axis=2) < r + 0.05).all(axis=1) & (h < 0.3).all(axis=1)
        k = k[inside & (n[k] @ axis > -0.3)]                    # a cut looks outward, the back of the wall looks inward
        for t in a[k]:                                          # the cone has long triangles, so points are spread over them
            m = int(np.ceil(np.linalg.norm(t - np.roll(t, 1, axis=0), axis=1).max() / step))
            i, j = np.meshgrid(np.arange(m + 1), np.arange(m + 1))
            ok = i + j <= m
            x, y = i[ok] / m, j[ok] / m
            pts.append(t[0] + x[:, None] * (t[1] - t[0]) + y[:, None] * (t[2] - t[0]))
    if not pts:
        return np.zeros(len(v), bool)
    return cKDTree(np.vstack(pts)).query(v, workers=-1)[0] <= wall + slack


def cavities(v, f):
    """Closed hollows inside the metal: resin or wax cannot run out of them. Returns their volumes."""
    part = topology.face_components(f)
    t = v[f].astype(np.float64)
    vol = np.bincount(part, np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])) / 6)
    return [float(-x) for x in vol if x < -1e-3], int((vol > 1e-6).sum())


# ---- printing ------------------------------------------------------------------------------------------
def turn_to_plate(up):
    """Rotation that brings `up` to +Z, the way a printer builds."""
    z = np.asarray(up, float)
    z = z / np.linalg.norm(z)
    x = np.cross([0, 1, 0] if abs(z[1]) < 0.9 else [0, 0, 1], z)
    x /= np.linalg.norm(x)
    return np.stack([x, np.cross(z, x), z])


@dataclass
class Printing:
    size: np.ndarray
    hanging: np.ndarray           # vertices on faces that need support
    area: float
    inner_area: float
    islands: list = field(default_factory=list)     # points where a layer starts in the air


def hanging_faces(v, f, up, angle):
    """Faces flatter than `angle` degrees from the plate that look down."""
    n = topology.face_normals(v, f)
    a = np.linalg.norm(n, axis=1)
    down = -(n @ np.asarray(up, float)) / np.maximum(a, 1e-15)
    return down > np.cos(np.radians(angle)), a / 2


def printing(v, f, labels, up, angle=45.0, layer=0.1, progress=lambda x, m="": None):
    """What a resin printer has to support when the part is built along `up`."""
    up = np.asarray(up, float) / np.linalg.norm(up)
    face, area = hanging_faces(v, f, up, angle)
    hang = np.zeros(len(v), bool)
    hang[f[face].ravel()] = True
    inner = (labels[f] == INNER).all(axis=1) if labels is not None else np.zeros(len(f), bool)
    r = turn_to_plate(up)
    q = v @ r.T
    pitch = max(layer, fit_pitch(q, 0.1, 0))
    lo, shape = _grid(q, pitch, 0)
    solid = sdf.inside_mask(q, f, lo, pitch, shape)
    progress(0.6, "Looking for parts that start in the air")
    islands, below = [], None
    ring = np.ones((3, 3), bool)
    for k in range(shape[2]):
        now = solid[:, :, k]
        if now.any():
            lab, n = ndimage.label(now, ring)
            if below is None:
                pass                                                          # stands on the plate
            else:
                held = np.unique(lab[ndimage.binary_dilation(below, ring) & now])
                for i in np.setdiff1d(np.arange(1, n + 1), held):
                    at = np.argwhere(lab == i)
                    p = np.r_[at[np.linalg.norm(at - at.mean(axis=0), axis=1).argmin()], k] * pitch + lo
                    islands.append((p @ r).tolist())
        below = now if now.any() or below is not None else None
    return Printing(np.ptp(q, axis=0), hang, float(area[face].sum()), float(area[face & inner].sum()), islands)


def best_way_up(v, f, labels, angle=45.0, height_weight=0.15):
    """Build direction with little to support, above all not on the fitting surface."""
    n = topology.face_normals(v, f)
    a = np.linalg.norm(n, axis=1)
    n, a = n / np.maximum(a, 1e-15)[:, None], a / 2
    w = a * np.where((labels[f] == INNER).all(axis=1), 6.0, 1.0) if labels is not None else a
    k = np.arange(400) + 0.5
    t, z = np.pi * (1 + 5 ** 0.5) * k, 1 - 2 * k / 400
    ways = np.stack([np.sqrt(1 - z * z) * np.cos(t), z, np.sqrt(1 - z * z) * np.sin(t)], 1)
    step = max(1, len(f) // 60_000)
    down = -(n[::step] @ ways.T)
    cost = step * (w[::step, None] * (down > np.cos(np.radians(angle)))).sum(axis=0)
    cost = cost + height_weight * a.sum() ** 0.5 * np.ptp(v[::max(1, len(v) // 20_000)] @ ways.T, axis=0)
    return ways[int(cost.argmin())]


# ---- compensation ----------------------------------------------------------------------------------------
def polish_allowance(v, f, labels, amount, wheel=1.0, progress=lambda x, m="": None):
    """
    Add `amount` mm where a polishing wheel reaches the outside. The fitting surface, the inside
    of stone seats and narrow grooves keep their size. Returns new vertices and the movement.
    """
    surf = Surface(v, f)
    progress(0.1, "Finding where polishing takes metal away")
    far, _ = out_of_reach(surf, f, wheel, inside=False)
    move = amount * np.clip((0.35 - far) / 0.2, 0, 1)
    if labels is not None and (labels == INNER).any():
        fixed = labels == INNER
        move[fixed] = 0
        for _ in range(3):                                          # fade out over the rim
            move = np.where(fixed, 0, np.minimum(move, surf.average @ move + 0.25 * amount))
    for _ in range(2):
        move = np.minimum(move, surf.average @ move + 0.1 * amount)
    return surf.v + surf.n * move[:, None], move


def factors(cast_percent, print_percent):
    """
    Scale per axis. Both numbers are how much smaller than ordered a part comes out: a casting
    that shrinks by 2 % needs a pattern of 1 / 0.98.
    """
    s = np.asarray(print_percent, float)
    return 1 / (1 - cast_percent / 100) / (1 - s / 100)

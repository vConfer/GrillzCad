"""Mesh repair: welding, orientation, hole filling, removal of debris."""
import manifold3d
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from backend.geometry import topology as topo


def compact(v, f):
    """Drop unused vertices and number the rest in order of first use (good GPU locality)."""
    if not len(f):
        return np.zeros((0, 3), v.dtype), np.zeros((0, 3), np.int64)
    uniq, first, inv = np.unique(f.reshape(-1), return_index=True, return_inverse=True)
    order = np.argsort(first)
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    return v[uniq[order]], rank[inv.reshape(-1)].reshape(-1, 3)


def weld(v, f, tolerance=0.0):
    """Merge identical vertices; with a tolerance (mm) also merge vertices closer than that."""
    v = np.asarray(v, np.float32) + 0.0  # + 0.0 turns -0.0 into 0.0
    # exact comparison of the 3 x 32 bits, as two rounds of 64-bit integers (fast to sort)
    bits = np.ascontiguousarray(v).view(np.uint32).astype(np.uint64)
    _, xy = np.unique(bits[:, 0] << np.uint64(32) | bits[:, 1], return_inverse=True)
    _, first, inv = np.unique(xy.reshape(-1).astype(np.uint64) << np.uint64(32) | bits[:, 2],
                              return_index=True, return_inverse=True)
    v, f = v[first], inv.reshape(-1)[f]
    if tolerance > 0:
        pairs = cKDTree(v).query_pairs(tolerance, output_type="ndarray")
        if len(pairs):
            n = len(v)
            _, lab = connected_components(
                coo_matrix((np.ones(len(pairs), np.int8), (pairs[:, 0], pairs[:, 1])), shape=(n, n)),
                directed=False)
            count = np.bincount(lab)
            v = np.stack([np.bincount(lab, v[:, k]) / count for k in range(3)], 1).astype(np.float32)
            f = lab[f]
    return compact(v, drop_bad_faces(f))


def drop_bad_faces(f):
    """Remove faces that use a vertex twice, and repeated faces."""
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0])]
    if not len(f):
        return f
    s = np.sort(f, axis=1).astype(np.int64)
    n = int(s.max()) + 1
    _, rank = np.unique(s[:, 0] * n + s[:, 1], return_inverse=True)
    _, first = np.unique(rank.reshape(-1).astype(np.int64) * n + s[:, 2], return_index=True)
    return f[np.sort(first)]


def drop_excess_faces(v, f):
    """On edges shared by more than two faces keep the two largest faces."""
    e = topo.build_edges(f)
    bad = np.flatnonzero(e.count[e.unique_id] > 2)
    if not len(bad):
        return f
    size = np.linalg.norm(topo.face_normals(v, f), axis=1)
    order = bad[np.lexsort((-size[bad // 3], e.unique_id[bad]))]
    uid = e.unique_id[order]
    start = np.r_[0, np.flatnonzero(np.diff(uid)) + 1]
    rank = np.arange(len(uid)) - np.repeat(start, np.diff(np.r_[start, len(uid)]))
    keep = np.ones(len(f), bool)
    keep[order[rank >= 2] // 3] = False
    return f[keep]


def fix_orientation(v, f):
    """
    Make neighbouring faces agree and closed parts face outwards.

    Uses the signed double cover of the face graph: node i is face i as given,
    node n+i is the same face flipped. Neighbours that already agree link
    i-j, those that disagree link i-(n+j). Connected components then give the
    set of faces to flip without walking the mesh in Python.
    """
    n = len(f)
    if not n:
        return f, 0
    e = topo.build_edges(f)
    a, b = e.pairs()
    disagree = (e.start[a] == e.start[b]).astype(np.int64)
    fa, fb = a // 3, b // 3
    rows = np.concatenate([fa, fa + n])
    cols = np.concatenate([fb + n * disagree, fb + n * (1 - disagree)])
    _, lab = connected_components(coo_matrix((np.ones(len(rows), np.int8), (rows, cols)),
                                             shape=(2 * n, 2 * n)), directed=False)
    flip = lab[:n] > lab[n:]
    part = np.unique(np.minimum(lab[:n], lab[n:]), return_inverse=True)[1].reshape(-1)
    size = np.bincount(part)
    flip ^= (np.bincount(part, flip) * 2 > size)[part]   # change as few faces as possible
    f = np.where(flip[:, None], f[:, ::-1], f)

    # Closed parts must have positive volume, unless they are a cavity inside another part.
    open_part = np.zeros(len(size), bool)
    open_part[part[e.boundary // 3]] = True
    vol = np.bincount(part, topo.signed_volumes(v, f))
    lo, hi = np.full((len(size), 3), np.inf), np.full((len(size), 3), -np.inf)
    np.minimum.at(lo, part, v[f].min(axis=1))
    np.maximum.at(hi, part, v[f].max(axis=1))
    wrong = (~open_part) & (vol < 0)
    for p in np.flatnonzero(wrong):
        inside = (lo < lo[p]).all(axis=1) & (hi > hi[p]).all(axis=1)
        if inside.any():
            wrong[p] = False
    f = np.where(wrong[part][:, None], f[:, ::-1], f)
    return f, int((flip ^ wrong[part]).sum())


def _fan(loop, center_index):
    return np.stack([loop, np.roll(loop, -1), np.full(len(loop), center_index)], 1)


def _planar_cap(p, loop):
    """Triangulate a loop in its best-fit plane, or None when it folds over itself there."""
    normal = np.cross(p - p.mean(axis=0), np.roll(p, -1, axis=0) - p.mean(axis=0)).sum(axis=0)
    length = np.linalg.norm(normal)
    if length < 1e-12:
        return None
    normal /= length
    x = np.cross(normal, [1.0, 0, 0] if abs(normal[0]) < 0.9 else [0, 1.0, 0])
    x /= np.linalg.norm(x)
    uv = np.stack([p @ x, p @ np.cross(normal, x)], 1)
    tri = np.asarray(manifold3d.triangulate([uv], allow_convex=False), np.int64)
    if len(tri) != len(loop) - 2:
        return None
    t = uv[tri]
    d1, d2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    double = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    if double.min() < -1e-6 * length:
        return None
    return loop[tri]


def close_loop(v, loop):
    """Extra vertices (none or one in the middle) and triangles that close an open outline."""
    p = v[loop].astype(np.float64)
    cap = _planar_cap(p, loop)
    if cap is None or len(loop) < 4:
        return p.mean(axis=0)[None], _fan(loop, len(v))
    return np.zeros((0, 3)), cap


def fill_holes(v, f, max_length=None):
    """
    Close holes whose outline is at most `max_length` mm (None = all).
    Returns v, f, number filled, number left open.
    """
    loops = topo.boundary_loops(f)
    n = int(f.max()) + 1 if len(f) else 1
    existing = np.sort(np.r_[f[:, 0] * n + f[:, 1], f[:, 1] * n + f[:, 2], f[:, 2] * n + f[:, 0]])

    def exists(a, b):
        keys = np.r_[a * n + b, b * n + a]
        i = np.minimum(np.searchsorted(existing, keys), len(existing) - 1)
        return (existing[i] == keys).any()

    new_v, new_f, left, count = [], [], 0, len(v)
    for loop in loops:
        if max_length is not None and topo.loop_length(v, loop) > max_length:
            left += 1
            continue
        p = v[loop].astype(np.float64)
        cap = _planar_cap(p, loop)
        if cap is not None and len(loop) > 3:
            # an inner edge of the cap must not coincide with an edge of the mesh
            half = np.concatenate([cap[:, [0, 1]], cap[:, [1, 2]], cap[:, [2, 0]]])
            pos = {int(x): i for i, x in enumerate(loop)}
            i, j = (np.array([pos[int(x)] for x in half[:, k]]) for k in (0, 1))
            inner = (np.abs(i - j) != 1) & (np.abs(i - j) != len(loop) - 1)
            if inner.any() and exists(half[inner, 0], half[inner, 1]):
                cap = None
        if cap is None:
            cap = _fan(loop, count)
            new_v.append(p.mean(axis=0))
            count += 1
        new_f.append(cap)
    if new_f:
        f = np.concatenate([f, *new_f])
    if new_v:
        v = np.concatenate([v, np.asarray(new_v, v.dtype)])
    return v, f, len(loops) - left, left


def drop_small_parts(v, f, min_share):
    """Remove disconnected parts with less than `min_share` (0-1) of the area of the largest part."""
    part = topo.face_components(f)
    size = np.bincount(part, np.linalg.norm(topo.face_normals(v, f), axis=1))
    keep = size >= min_share * size.max()
    return f[keep[part]], int((~keep).sum())


def repair(v, f, weld_tolerance=0.0, min_part_share=0.0, fill=True, max_hole_mm=None, orient=True):
    """Run the selected steps. Returns v, f and a list of what was changed, in plain words."""
    log = []
    before_v, before_f = len(np.unique(f)), len(f)
    v, f = weld(v, f, weld_tolerance)
    if len(v) < before_v:
        log.append(f"Merged {before_v - len(v):,} duplicate vertices")
    if len(f) < before_f:
        log.append(f"Removed {before_f - len(f):,} collapsed or duplicate triangles")
    n = len(f)
    f = drop_excess_faces(v, f)
    if len(f) < n:
        log.append(f"Removed {n - len(f):,} extra triangles on non-manifold edges")
    if min_part_share > 0 and len(f):
        f, dropped = drop_small_parts(v, f, min_part_share)
        if dropped:
            log.append(f"Removed {dropped:,} small loose parts")
    if orient:
        f, flipped = fix_orientation(v, f)
        if flipped:
            log.append(f"Flipped {flipped:,} triangles so that all normals point outwards")
    if fill and len(f):
        v, f, filled, left = fill_holes(v, f, max_hole_mm)
        if filled:
            log.append(f"Filled {filled:,} holes")
            if orient:
                f, _ = fix_orientation(v, f)   # a part that is now closed may be inside out
        if left:
            log.append(f"Left {left:,} holes open because they are longer than the limit")
    v, f = compact(v, f)
    return v, f, log

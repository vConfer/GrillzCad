"""
Self-intersection detection.

Broad phase: a balanced box tree over Morton-ordered triangles, tested against
itself level by level with NumPy. Narrow phase: every triangle pair is tested
with segment/triangle intersection (the edges of each against the other).

Not detected: coplanar triangles that overlap without crossing. Exact duplicate
triangles are caught by the topology report instead.
"""
import os
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np

LEAF = 4
CHUNK = 250_000


def _morton(p):
    lo, hi = p.min(axis=0), p.max(axis=0)
    q = ((p - lo) / max((hi - lo).max(), 1e-12) * 1023).astype(np.uint64)
    code = np.zeros(len(p), np.uint64)
    for bit in range(10):
        for k in range(3):
            code |= ((q[:, k] >> np.uint64(bit)) & np.uint64(1)) << np.uint64(3 * bit + k)
    return code


def _segments_hit(p, q, t):
    """Does segment p-q pass through the inside of triangle t? (Möller-Trumbore)"""
    d = q - p
    e1, e2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    h = np.cross(d, e2)
    det = np.einsum("ij,ij->i", e1, h)
    scale = np.linalg.norm(np.cross(e1, e2), axis=1) * np.linalg.norm(d, axis=1)
    ok = np.abs(det) > 1e-9 * scale + 1e-300
    inv = 1 / np.where(ok, det, 1)
    s = p - t[:, 0]
    u = np.einsum("ij,ij->i", s, h) * inv
    c = np.cross(s, e1)
    w = np.einsum("ij,ij->i", d, c) * inv
    r = np.einsum("ij,ij->i", e2, c) * inv
    eps = 1e-6   # touching is not intersecting
    return ok & (u > eps) & (w > eps) & (u + w < 1 - eps) & (r > eps) & (r < 1 - eps)


def _pairs_cross(v, f, a, b):
    """Triangle pairs (a, b) that really cross. Neighbours are handled by their free edges."""
    fa, fb = f[a], f[b]
    shared = (fa[:, :, None] == fb[:, None, :])
    test = shared.sum(axis=(1, 2)) < 2             # neighbours across an edge cannot cross
    a, b, fa, fb, shared = a[test], b[test], fa[test], fb[test], shared[test]
    ta, tb = v[fa], v[fb]
    in_a, in_b = shared.any(axis=2), shared.any(axis=1)
    hit = np.zeros(len(a), bool)
    for k in range(3):
        j = (k + 1) % 3
        for t, o, common in ((ta, tb, in_a), (tb, ta, in_b)):
            m = np.flatnonzero(~hit & ~common[:, k] & ~common[:, j])
            if len(m):
                hit[m] = _segments_hit(t[m, k], t[m, j], o[m])
    return a[hit], b[hit]


def self_intersections(v, f, progress=lambda x: None, limit=20_000):
    """Indices of triangles that cross another triangle (stops after about `limit` pairs)."""
    n = len(f)
    if n < 2:
        return np.zeros(0, np.int64)
    v = v.astype(np.float64)
    order = np.argsort(_morton(v[f].mean(axis=1)), kind="stable")
    f = f[order]
    depth = max(0, int(np.ceil(np.log2(n / LEAF))))
    leaves = 1 << depth
    # leaf i holds triangles i*LEAF .. i*LEAF+LEAF-1; empty slots get inverted boxes
    lo = np.full((leaves * LEAF, 3), np.inf)
    hi = np.full((leaves * LEAF, 3), -np.inf)
    lo[:n], hi[:n] = v[f].min(axis=1), v[f].max(axis=1)
    # float32 boxes are twice as fast; round outwards so that nothing is missed
    lo = np.nextafter(lo.astype(np.float32), np.float32(-np.inf))
    hi = np.nextafter(hi.astype(np.float32), np.float32(np.inf))
    lo[n:], hi[n:] = np.inf, -np.inf
    tri_lo, tri_hi = lo, hi
    levels = [(lo.reshape(leaves, LEAF, 3).min(axis=1), hi.reshape(leaves, LEAF, 3).max(axis=1))]
    while len(levels[0][0]) > 1:
        l, h = levels[0]
        levels.insert(0, (l.reshape(-1, 2, 3).min(axis=1), h.reshape(-1, 2, 3).max(axis=1)))

    def overlap(l, h, i, j):
        return ((l[i] <= h[j]) & (l[j] <= h[i])).all(axis=1)

    i = j = np.zeros(1, np.int64)
    for l, h in levels[1:]:
        ci = np.concatenate([2 * i, 2 * i, 2 * i + 1, 2 * i + 1])
        cj = np.concatenate([2 * j, 2 * j + 1, 2 * j, 2 * j + 1])
        keep = ci <= cj
        ci, cj = ci[keep], cj[keep]
        parts = [np.flatnonzero(overlap(l, h, ci[s:s + CHUNK], cj[s:s + CHUNK])) + s
                 for s in range(0, len(ci), CHUNK)]
        keep = np.concatenate(parts)
        i, j = ci[keep], cj[keep]

    la, lb = (x.reshape(-1) for x in np.meshgrid(np.arange(LEAF), np.arange(LEAF), indexing="ij"))
    step = CHUNK // LEAF ** 2

    def test(s):
        a = (i[s:s + step, None] * LEAF + la).reshape(-1)
        b = (j[s:s + step, None] * LEAF + lb).reshape(-1)
        keep = np.flatnonzero((a < b) & (b < n))
        a, b = a[keep], b[keep]
        keep = np.flatnonzero(overlap(tri_lo, tri_hi, a, b))
        return _pairs_cross(v, f, a[keep], b[keep])

    found, total = [], 0
    starts = range(0, len(i), step)
    with ThreadPoolExecutor(min(8, os.cpu_count() or 1)) as pool:   # NumPy releases the GIL
        tasks = [pool.submit(test, s) for s in starts]
        for k, task in enumerate(as_completed(tasks)):
            a, b = task.result()
            found += [a, b]
            total += len(a)
            progress((k + 1) / len(tasks))
            if total >= limit:
                pool.shutdown(wait=False, cancel_futures=True)
                break
    return np.unique(order[np.concatenate(found)]) if found else np.zeros(0, np.int64)


def settle(v, f, most=0.006, rounds=60):
    """
    Undo crossings that only come from rounding, by moving the points of the triangles involved by a
    few thousandths of a millimetre. Returns the vertices and how many triangles still cross.
    """
    v = np.array(v, np.float32)
    hits = self_intersections(v, f)
    if not len(hits) or len(hits) > 2000:
        return v, len(hits)
    # only the surroundings have to be looked at again
    near = np.zeros(len(v), bool)
    near[f[hits]] = True
    for _ in range(3):
        near[f[near[f].any(axis=1)]] = True
    sub = f[near[f].any(axis=1)]
    used, g = np.unique(sub, return_inverse=True)
    g = g.reshape(-1, 3)
    w = v[used].copy()
    rng = np.random.default_rng(1)
    bad = self_intersections(w, g)
    for i in range(rounds):
        if not len(bad):
            break
        move = np.unique(g[bad])
        trial = w.copy()
        trial[move] += rng.normal(0, most / 3 * (0.3 + 0.7 * i / rounds), (len(move), 3)).clip(-most, most).astype(np.float32)
        now = self_intersections(trial, g)
        if len(now) < len(bad):
            w, bad = trial, now
    out = v.copy()
    out[used] = w
    left = len(self_intersections(out, f))
    return (out, left) if left < len(hits) else (v, len(hits))

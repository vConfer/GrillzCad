"""Subdivision and reduction."""
import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import splu
from scipy.spatial import Delaunay

from backend.geometry import topology as topo
from backend.geometry.repair import close_loop, compact


def refine_faces(v, f, selected, mask=None):
    """
    Split every edge of the selected faces in half. Neighbouring faces are cut to
    match (red-green refinement), so no gaps appear at the border.
    Positions of existing vertices do not change.
    """
    e = topo.build_edges(f)
    split = np.zeros(len(e.count), bool)
    split[e.unique_id.reshape(-1, 3)[selected].reshape(-1)] = True
    ids = np.cumsum(split) - 1 + len(v)
    _, first = np.unique(e.unique_id, return_index=True)
    first = first[split]
    new_v = np.concatenate([v, (v[e.start[first]] + v[e.end[first]]) * np.asarray(0.5, v.dtype)])
    new_mask = None
    if mask is not None:
        new_mask = np.concatenate([mask, (mask[e.start[first]] + mask[e.end[first]]) * np.asarray(0.5, mask.dtype)])

    he = e.unique_id.reshape(-1, 3)
    cut = split[he]
    n = cut.sum(axis=1)
    out = [f[n == 0]]
    # rotate so that the pattern of cut edges is the same for every face in a group
    def rotated(sel, k):
        r = (k[:, None] + np.arange(3)) % 3
        return np.take_along_axis(f[sel], r, 1).T, np.take_along_axis(ids[he[sel]], r, 1).T

    s = np.flatnonzero(n == 1)
    if len(s):
        (a, b, c), (m, _, _) = rotated(s, cut[s].argmax(axis=1))
        out += [np.stack([a, m, c], 1), np.stack([m, b, c], 1)]
    s = np.flatnonzero(n == 2)
    if len(s):
        # rotate so that the uncut edge is c-a; cut the corner at b, split the rest on its short diagonal
        (a, b, c), (m, k, _) = rotated(s, ((~cut[s]).argmax(axis=1) + 1) % 3)
        out.append(np.stack([m, b, k], 1))
        short = np.linalg.norm(new_v[a] - new_v[k], axis=1) <= np.linalg.norm(new_v[m] - new_v[c], axis=1)
        q = short
        out += [np.stack([a[q], m[q], k[q]], 1), np.stack([a[q], k[q], c[q]], 1),
                np.stack([a[~q], m[~q], c[~q]], 1), np.stack([m[~q], k[~q], c[~q]], 1)]
    s = np.flatnonzero(n == 3)
    if len(s):
        a, b, c = f[s].T
        m, k, l = ids[he[s]].T
        out += [np.stack(x, 1) for x in ((a, m, l), (m, b, k), (l, k, c), (m, k, l))]
    return new_v, np.concatenate(out).astype(np.int64), new_mask


def loop_subdivide(v, f):
    """One step of Loop subdivision: 4x the triangles and a smoother surface. Open borders keep their line."""
    e = topo.build_edges(f)
    if (e.count > 2).any():
        raise ValueError("non-manifold")
    n = len(v)
    v = v.astype(np.float64)
    ne = len(e.count)
    _, first = np.unique(e.unique_id, return_index=True)
    s, t = e.start[first], e.end[first]
    opposite = np.roll(f, -2, axis=1).reshape(-1)       # vertex facing each half-edge
    opp_sum = np.stack([np.bincount(e.unique_id, v[opposite, k], ne) for k in range(3)], 1)
    border = e.count == 1
    mid = np.where(border[:, None], (v[s] + v[t]) / 2, (v[s] + v[t]) * 3 / 8 + opp_sum / 8)

    ring = lambda a, b: np.stack([np.bincount(a, v[b, k], n) + np.bincount(b, v[a, k], n) for k in range(3)], 1)
    deg = np.bincount(s, minlength=n) + np.bincount(t, minlength=n)
    d = np.maximum(deg, 1)
    beta = (5 / 8 - (3 / 8 + np.cos(2 * np.pi / d) / 4) ** 2) / d
    even = v * (1 - d * beta)[:, None] + ring(s, t) * beta[:, None]
    bs, bt = s[border], t[border]
    bdeg = np.bincount(bs, minlength=n) + np.bincount(bt, minlength=n)
    even = np.where((bdeg == 2)[:, None], v * 3 / 4 + ring(bs, bt) / 8, even)
    even = np.where(((bdeg > 0) & (bdeg != 2))[:, None], v, even)

    a, b, c = f.T
    m, k, l = (e.unique_id.reshape(-1, 3) + n).T
    out = np.concatenate([np.stack(x, 1) for x in ((a, m, l), (m, b, k), (l, k, c), (m, k, l))])
    return np.concatenate([even, mid]).astype(np.float32), out


def decimate(v, f, target_faces):
    """Quadric edge-collapse reduction to about `target_faces`."""
    import fast_simplification
    from backend.geometry.repair import drop_bad_faces
    if target_faces >= len(f):
        return v, f
    nv, nf = fast_simplification.simplify(np.asarray(v, np.float32), np.asarray(f, np.int32),
                                          target_count=int(target_faces), agg=5)
    return compact(np.asarray(nv, np.float32), drop_bad_faces(np.asarray(nf, np.int64)))


def _even_cap(p, size):
    """
    Triangles of about `size` that fill the outline p, seen along its mean normal: extra points and
    faces (numbers below len(p) are the outline). None when the outline overlaps itself in that view.
    """
    normal = np.cross(p - p.mean(axis=0), np.roll(p, -1, axis=0) - p.mean(axis=0)).sum(axis=0)
    normal /= max(np.linalg.norm(normal), 1e-12)
    x = np.cross(normal, np.eye(3)[np.abs(normal).argmin()])
    x /= np.linalg.norm(x)
    y = np.cross(normal, x)
    q = np.stack([(p - p.mean(axis=0)) @ x, (p - p.mean(axis=0)) @ y], 1)
    e = np.roll(q, -1, axis=0) - q

    def inside(c):
        r = c[:, None] - q[None]
        up = (q[None, :, 1] <= c[:, None, 1]) != (np.roll(q, -1, axis=0)[None, :, 1] <= c[:, None, 1])
        with np.errstate(divide="ignore", invalid="ignore"):
            left = r[:, :, 0] < e[None, :, 0] * r[:, :, 1] / e[None, :, 1]
        return (up & left).sum(axis=1) % 2 == 1

    lo, hi = q.min(axis=0), q.max(axis=0)
    if np.prod((hi - lo) / size) > 200_000:
        return None
    gx, gy = np.meshgrid(np.arange(lo[0], hi[0], size), np.arange(lo[1], hi[1], size * 0.866))
    gx[1::2] += size / 2
    grid = np.stack([gx.ravel(), gy.ravel()], 1)
    grid = grid[inside(grid)]
    if len(grid):
        t = np.clip(((grid[:, None] - q) * e).sum(axis=2) / np.maximum((e ** 2).sum(axis=1), 1e-18), 0, 1)
        grid = grid[np.linalg.norm(grid[:, None] - q - t[:, :, None] * e, axis=2).min(axis=1) > 0.55 * size]
    pts = np.vstack([q, grid])
    tri = Delaunay(pts).simplices.astype(np.int64)
    tri = tri[inside(pts[tri].mean(axis=1))]
    a, b, c = pts[tri[:, 0]], pts[tri[:, 1]], pts[tri[:, 2]]
    turned = (b - a)[:, 0] * (c - a)[:, 1] - (b - a)[:, 1] * (c - a)[:, 0] < 0
    tri[turned] = tri[turned][:, ::-1]
    n = len(p)
    ends = {(int(s), int(t)) for s, t in np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])}
    border = {k for k in ends if k[::-1] not in ends}
    if border != {(i, (i + 1) % n) for i in range(n)}:
        return None
    return p.mean(axis=0) + grid @ np.stack([x, y]), tri


def patch(v, f, loop):
    """Close one open outline with a surface as fine as its surroundings that runs on smoothly from them."""
    kind = v.dtype
    p = v[loop].astype(np.float64)
    size = np.median(np.linalg.norm(p - np.roll(p, 1, axis=0), axis=1))
    own = np.zeros(len(v))                               # 1 on the cap and its outline; halves keep it
    own[loop] = 1
    even = _even_cap(p, size)
    if even is not None:
        extra, cap = even
        cap = np.r_[loop, len(v) + np.arange(len(extra))][cap]
        v, f = np.vstack([v.astype(np.float64), extra]), np.vstack([f, cap]).astype(np.int64)
        own = np.r_[own, np.ones(len(extra))]
    else:
        middle, cap = close_loop(v, loop)
        v, f = np.vstack([v.astype(np.float64), middle]), np.vstack([f, cap]).astype(np.int64)
        own = np.r_[own, np.ones(len(middle))]
        for _ in range(8):
            inner = (own[f] == 1).all(axis=1)
            t = v[f[inner]]
            long = np.zeros(len(f), bool)
            long[inner] = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > 1.3 * size
            if not long.any():
                break
            v, f, own = refine_faces(v, f, long, own)
    inner = (own[f] == 1).all(axis=1)
    around = np.isin(f, f[inner]).any(axis=1)            # the cap and two rings of faces about it
    around = np.isin(f, f[around]).any(axis=1)
    used, g = np.unique(f[around], return_inverse=True)
    g = g.reshape(-1, 3)
    free = np.ones(len(used), bool)
    free[g[~inner[around]]] = False
    if free.any():                                       # least bending with the surroundings held
        x = v[used]
        i, j = np.concatenate([g[:, [0, 1]], g[:, [1, 2]], g[:, [2, 0]]]).T
        n = len(used)
        a = sp.coo_matrix((np.ones(2 * len(i)), (np.r_[i, j], np.r_[j, i])), shape=(n, n)).tocsr()
        a.data[:] = 1                                    # equal weights also spread the points evenly
        lap = sp.eye(n) - sp.diags(1 / np.asarray(a.sum(axis=1)).ravel()) @ a
        rows = lap[np.isin(np.arange(n), g[inner[around]])]
        m, rest = rows[:, free], rows[:, ~free] @ x[~free]
        solve = splu((m.T @ m).tocsc())
        x[free] = solve.solve(-(m.T @ rest))
        v[used] = x
    return v.astype(kind), f

"""Subdivision and reduction."""
import numpy as np

from backend.geometry import topology as topo
from backend.geometry.repair import compact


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

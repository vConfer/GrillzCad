"""Offset, hollow, solidify, edge rounding and chamfers for closed or open meshes."""
import manifold3d as m3
import numpy as np
from scipy.spatial import cKDTree

from backend.geometry import sdf, topology
from backend.geometry.segmentation import Surface
from backend.geometry.shell import Nearest, _near_nodes


def offset(v, f, distance, pitch, progress=lambda x, m="": None):
    """Closed surface at `distance` mm from a closed mesh (positive = outside), with exact distances."""
    g = sdf.signed_distance_grid(v, f, pitch, abs(distance) + 3 * pitch, progress)
    return sdf.extract_surface(g, distance)


def round_edges(v, f, radius, pitch, mask=None, progress=lambda x, m="": None):
    """
    Round convex edges and corners like a ball of `radius` rolling along the inside.
    With a vertex mask, only near vertices with a mask above one half.
    """
    pitch = min(pitch, radius / 4)
    band = radius + 3 * pitch
    g = sdf.signed_distance_grid(v, f, pitch, band, lambda x, m="": progress(0.5 * x, m))
    iv, if_ = sdf.extract_surface(g, -radius)
    if not len(if_):
        return np.zeros((0, 3), np.float32), if_
    near = Nearest(iv, if_, pitch, np.zeros((len(iv), 3)))
    ridge = _creases(v, f, iv, if_, radius, pitch)
    want = (np.abs(g.field) < 2.5 * pitch)
    nodes = np.argwhere(want)
    opened = np.where(g.field < 0, -band, band).astype(np.float32)
    step = 500_000
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        q = ix * pitch + g.origin
        dist = near.query(q, 3)[0]
        if ridge is not None:
            dist = np.minimum(dist, ridge.query(q, workers=-1)[0])
        opened[tuple(ix.T)] = dist - radius
        progress(0.55 + 0.35 * min(1, (s + step) / len(nodes)), "Rounding")
    if mask is not None:
        marked = np.asarray(v, np.float64)[mask > 0.5]
        if not len(marked):
            return np.zeros((0, 3), np.float32), if_[:0]
        region = _near_nodes(marked, g.origin, pitch, g.field.shape, 2 * pitch)
        opened = np.where(region, opened, g.field)
    return sdf.extract_surface(sdf.Grid(np.maximum(opened, g.field), g.origin, pitch))


def _creases(v, f, iv, if_, radius, pitch):
    """
    The eroded shape has sharp creases that the grid cuts off. Rebuild them: every eroded
    vertex knows its exact tangent plane, and the planes of a triangle meet on the crease.
    """
    v = np.asarray(v, np.float64)
    near = Nearest(v, f, pitch, np.zeros((len(v), 3)))
    p = iv.astype(np.float64)
    _, face, bary = near.query(p)
    n = near.interpolate(v, face, bary) - p
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    tn, tp = n[if_], p[if_]
    bent = np.minimum(np.einsum("ij,ij->i", tn[:, 0], tn[:, 1]), np.einsum("ij,ij->i", tn[:, 0], tn[:, 2])) < 0.97
    if not bent.any():
        return None
    tn, tp = tn[bent], tp[bent]
    c = tp.mean(axis=1)
    a = np.einsum("nki,nkj->nij", tn, tn) + np.eye(3) * 1e-4
    b = np.einsum("nki,nk->ni", tn, np.einsum("nkj,nkj->nk", tn, tp - c[:, None]))
    x = np.linalg.solve(a, b[:, :, None])[:, :, 0]
    ok = np.linalg.norm(x, axis=1) < 2 * pitch
    x = (x + c)[ok]
    if not len(x):
        return None
    x = x[near.query(x)[0] > radius - 0.02 * pitch]
    return cKDTree(x) if len(x) else None


def solidify(v, f, thickness, side, pitch, progress=lambda x, m="": None):
    """Give an open surface a wall: outside (along the normals), inside, or half on each side."""
    v = np.asarray(v, np.float64)
    surf = Surface(v, f)
    lo_d, hi_d = {"outside": (0.0, thickness), "inside": (-thickness, 0.0), "both": (-thickness / 2, thickness / 2)}[side]
    reach = max(-lo_d, hi_d)
    lo = v[np.unique(f)].min(axis=0) - reach - 3 * pitch
    shape = tuple(np.ceil((v[np.unique(f)].max(axis=0) + reach + 3 * pitch - lo) / pitch).astype(int) + 1)
    if np.prod(shape, dtype=np.float64) > sdf.MAX_VOXELS:
        raise sdf.GridTooLarge("This surface is too large for that level of detail. Use a coarser detail setting.")
    near = Nearest(v, f, pitch, surf.n)
    edges = topology.build_edges(f)
    b = edges.boundary
    ends = np.stack([edges.start[b], edges.end[b]], 1)
    out = _outward(v, f, b, ends)
    nodes = np.argwhere(_near_nodes(near.tree.data, lo, pitch, shape, reach + 2 * pitch))
    field = np.full(shape, np.float32(reach))
    step = 400_000
    seam = None
    if len(ends):
        a, c = v[ends[:, 0]], v[ends[:, 1]]
        k = np.maximum(np.ceil(np.linalg.norm(c - a, axis=1) / (pitch / 2)), 1).astype(int)
        i = np.repeat(np.arange(len(ends)), k)
        t = (np.arange(len(i)) - np.repeat(np.cumsum(k) - k, k) + 0.5) / k[i]
        seam = (cKDTree(a[i] + t[:, None] * (c - a)[i]), a[i] + t[:, None] * (c - a)[i], out[i])
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        q = ix * pitch + lo
        dist, face, bary = near.query(q)
        foot = near.interpolate(v, face, bary)
        normal = near.interpolate(surf.n, face, bary)
        up = np.where(np.einsum("ij,ij->i", q - foot, normal) < 0, -dist, dist)
        w = np.maximum(up - hi_d, lo_d - up)
        if seam is not None:                         # stop squarely at the open border
            _, k = seam[0].query(q, workers=-1)
            beyond = np.einsum("ij,ij->i", q - seam[1][k], seam[2][k])
            at_border = np.linalg.norm(foot - seam[1][k], axis=1) < 1.5 * pitch
            w = np.where(at_border, np.maximum(w, beyond), w)
        field[tuple(ix.T)] = w
        progress(0.1 + 0.7 * min(1, (s + step) / len(nodes)), "Building the wall")
    return sdf.extract_surface(sdf.Grid(field, lo, pitch))


def _outward(v, f, half_edges, ends):
    """Direction in the surface pointing away from it, for every open edge."""
    if not len(half_edges):
        return np.zeros((0, 3))
    n = topology.face_normals(v, f)[half_edges // 3]
    d = np.cross(v[ends[:, 1]] - v[ends[:, 0]], n)
    return d / np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-12)


def sharp_edges(v, f, min_angle):
    """Convex edges bent by more than `min_angle` degrees: vertex pairs and the normals of both faces."""
    e = topology.build_edges(f)
    a, b = e.pairs()
    n = topology.face_normals(v, f)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-300)
    na, nb = n[a // 3], n[b // 3]
    bent = np.einsum("ij,ij->i", na, nb) < np.cos(np.radians(min_angle))
    t = v[e.end[a]].astype(np.float64) - v[e.start[a]]
    convex = np.einsum("ij,ij->i", np.cross(na, nb), t) > 0
    k = bent & convex
    return np.stack([e.start[a][k], e.end[a][k]], 1), na[k], nb[k]


def chamfer(solid: m3.Manifold, v, f, first, second, min_angle=30.0, mask=None):
    """
    Cut a flat along every sharp convex edge. `first` and `second` are the distances from the
    edge on its two faces; the smaller-tilt face (pointing more upwards) gets `first`.
    Equal values make a chamfer, different ones a bevel.
    """
    v = np.asarray(v, np.float64)
    ends, na, nb = sharp_edges(v, f, min_angle)
    if mask is not None:
        k = (mask[ends] > 0.5).any(axis=1)
        ends, na, nb = ends[k], na[k], nb[k]
    if not len(ends):
        return None, 0
    if len(ends) > 20_000:
        raise ValueError("too many edges")
    swap = na[:, 1] < nb[:, 1] - 1e-9
    na[swap], nb[swap] = nb[swap].copy(), na[swap].copy()
    t = v[ends[:, 1]] - v[ends[:, 0]]
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    # inside each face, away from the edge
    da, db = np.cross(na, t), np.cross(nb, t)
    da *= np.sign(np.einsum("ij,ij->i", da, -nb))[:, None]
    db *= np.sign(np.einsum("ij,ij->i", db, -na))[:, None]
    count = np.bincount(ends.ravel(), minlength=len(v))
    big = max(first, second)
    # along a smooth chain, neighbouring cuts share the same section so that they join without steps
    acc = np.zeros((2, len(v), 3))
    for k, d in enumerate((da, db)):
        for c in (0, 1):
            np.add.at(acc[k], ends[:, c], d)
    acc /= np.maximum(np.linalg.norm(acc, axis=2, keepdims=True), 1e-12)
    cutters = []
    for i, (p, q) in enumerate(ends):
        pts = []
        for w, sgn in ((p, -1), (q, 1)):
            smooth = count[w] == 2 and acc[0, w] @ da[i] > 0.8 and acc[1, w] @ db[i] > 0.8
            a, b = (acc[0, w], acc[1, w]) if smooth else (da[i], db[i])
            at = v[w] + (0 if smooth or count[w] < 2 else sgn * big * 1.5) * t[i]
            if smooth:                               # mitre: keep the cut depth in the turn
                a, b = a / (acc[0, w] @ da[i]), b / (acc[1, w] @ db[i])
            out = -(a + b)
            out /= max(np.linalg.norm(out), 1e-9)
            x, y = at + a * first, at + b * second
            pts += [x, y, x + (x - y) * 0.02 + out * big, y + (y - x) * 0.02 + out * big]
        cutters.append(m3.Manifold.hull_points(np.array(pts)))
    cut = m3.Manifold.batch_boolean(cutters, m3.OpType.Add)
    return solid - cut, len(ends)

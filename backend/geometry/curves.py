"""Tools that follow a curve lying on a surface: regions, raised borders, grooves and trimming."""
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import sdf, topology
from backend.geometry.segmentation import Surface, grow
from backend.geometry.shell import Nearest, _near_nodes, combine_edge


class CurveError(ValueError):
    pass


def resample(points, closed, spacing):
    p = np.asarray(points, np.float64).reshape(-1, 3)
    if closed and len(p):
        p = np.vstack([p, p[:1]])
    seg = np.linalg.norm(np.diff(p, axis=0), axis=1)
    p = p[np.r_[True, seg > 1e-9]] if len(p) else p
    if len(p) < 2:
        raise CurveError("The curve needs at least two points.")
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    n = max(2, int(np.ceil(s[-1] / spacing)))
    at = np.linspace(0, s[-1], n + 1)
    q = np.stack([np.interp(at, s, p[:, k]) for k in range(3)], 1)
    return q[:-1] if closed else q


def tangents(p, closed):
    t = np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0) if closed else np.gradient(p, axis=0)
    return t / np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)


class SurfaceCurve:
    """Distance and side of surface points relative to a curve on that surface."""

    def __init__(self, points, closed, near: Nearest, spacing=0.05):
        self.p = resample(points, closed, spacing)
        self.closed = closed
        self.t = tangents(self.p, closed)
        _, face, bary = near.query(self.p)
        n = near.interpolate(near.n, face, bary)
        self.n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        self.side = np.cross(self.t, self.n)        # to the right when looking down on the surface
        self.tree = cKDTree(self.p)

    def lateral(self, q):
        """Signed distance across the curve (positive = right side) and the index of the closest curve point."""
        _, k = self.tree.query(q, workers=-1)
        r = q - self.p[k]
        r -= np.einsum("ij,ij->i", r, self.t[k])[:, None] * self.t[k] * (~self._end(k))[:, None]
        s = np.einsum("ij,ij->i", r, self.side[k])
        return np.where(s < 0, -1, 1) * np.linalg.norm(r, axis=1), k

    def _end(self, k):
        return np.zeros(len(k), bool) if self.closed else (k == 0) | (k == len(self.p) - 1)


def region_inside(v, f, points):
    """Vertices enclosed by a closed curve on the surface (the smaller of the two sides)."""
    surf = Surface(v, f)
    spacing = float(np.median(surf.length))
    near = Nearest(surf.v, f, spacing, surf.n)
    c = SurfaceCurve(points, True, near, min(0.05, spacing / 2))
    lat, k = c.lateral(surf.v)
    facing = np.einsum("ij,ij->i", surf.n, c.n[k]) > 0.2
    seeds = np.where((np.abs(lat) < max(2.5 * spacing, 0.3)) & facing, np.where(lat > 0, 1, 2), 0)
    if not (seeds == 1).any() or not (seeds == 2).any():
        raise CurveError("The curve does not enclose any mesh points. Draw it larger or refine the mesh.")
    side = grow(surf, seeds, np.ones(len(surf.v)))
    area = np.linalg.norm(topology.face_normals(surf.v, f), axis=1) / 6
    va = np.bincount(f.ravel(), np.repeat(area, 3), len(v))
    a, b = va[side == 1].sum(), va[side == 2].sum()
    inside = side == (1 if a <= b else 2)
    # only the patch that touches the curve
    fi = f[inside[f].all(axis=1)]
    if len(fi):
        part = topology.face_components(fi)
        lab = np.zeros(len(v), np.int64) - 1
        lab[fi.ravel()] = np.repeat(part, 3)
        touching = np.unique(lab[(seeds > 0) & inside & (lab >= 0)])
        inside &= (lab < 0) | np.isin(lab, touching)
    return inside


def _grid(points, reach, pitch):
    lo = points.min(axis=0) - reach - 3 * pitch
    shape = tuple(np.ceil((points.max(axis=0) + reach + 3 * pitch - lo) / pitch).astype(int) + 1)
    if np.prod(shape, dtype=np.float64) > sdf.MAX_VOXELS / 2:
        raise CurveError("The curve is too long for this level of detail. Use a coarser detail setting.")
    return lo, shape


def _local_faces(v, f, points, reach):
    t = v[f]
    c = t.mean(axis=1)
    r = np.linalg.norm(t - c[:, None], axis=2).max(axis=1)
    return f[cKDTree(points).query(c, workers=-1)[0] <= reach + r]


def strip(v, f, points, closed, width, height, profile="flat", place="centre", rounding=0.1, pitch=0.06,
          sink=0.15, groove=False, progress=lambda x, m="": None):
    """
    Solid band along a curve. It follows the surface: its height is the distance from the surface
    and its width is measured on it. Raised borders reach `sink` mm into the object so that they
    join it; for grooves `height` is the depth and the band reaches out of the object instead.
    place: centre, left or right of the drawing direction.
    """
    pitch = min(pitch, width / 5, height / 3)
    pts = resample(points, closed, 0.05)
    reach = max(height, sink) + width + 0.3
    local = _local_faces(np.asarray(v, np.float64), f, pts, 2 * reach)
    near = Nearest(v, local, max(pitch, 0.05), Surface(v, f).n)
    curve = SurfaceCurve(points, closed, near)
    lo, shape = _grid(curve.p, reach, pitch)
    nodes = np.argwhere(_near_nodes(curve.p, lo, pitch, shape, np.hypot(width, max(height, sink) + 0.2) + 2 * pitch))
    field = np.full(shape, np.float32(1.0))
    shift = {"centre": 0.0, "right": width / 2, "left": -width / 2}[place]
    low, high = (-height, sink) if groove else (-sink, height)
    step = 400_000
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        q = ix * pitch + lo
        dist, face, bary = near.query(q)
        foot = near.interpolate(near.v, face, bary)
        normal = near.interpolate(near.n, face, bary)
        up = np.where(np.einsum("ij,ij->i", q - foot, normal) < 0, -dist, dist)
        lat, k = curve.lateral(foot)
        across = np.abs(lat - shift) - width / 2
        wrong = np.einsum("ij,ij->i", normal, curve.n[k]) < 0       # the far side of a thin wall
        if profile == "round":
            x = np.clip(np.abs(lat - shift) / (width / 2), 0, 1)
            arc = np.sqrt(np.maximum(1 - x ** 2, 0))
            shaped = np.maximum(up - high * arc, across) if not groove else np.maximum(low * arc - up, across)
            other = low - up if not groove else up - high
        else:
            far = up - high if not groove else low - up
            shaped = combine_edge(far, across, min(rounding, 0.45 * width, 0.9 * height), "round")
            other = low - up if not groove else up - high
        field[tuple(ix.T)] = np.where(wrong, 1.0, np.maximum(shaped, other))
        progress(0.1 + 0.6 * min(1, (s + step) / len(nodes)), "Following the surface")
    sv, sf = sdf.extract_surface(sdf.Grid(field, lo, pitch))
    if not len(sf):
        raise CurveError("The band came out empty. Use a larger width or height.")
    part = topology.face_components(sf)
    vol = np.bincount(part, topology.signed_volumes(sv, sf))
    return sv, sf[(vol > 0.05 * vol.max())[part]]


def trim_wall(v, f, points, depth, pitch=0.06, progress=lambda x, m="": None):
    """Solid over the area enclosed by a closed curve, `depth` mm into the object, for cutting it away."""
    surf = Surface(v, f)
    near = Nearest(surf.v, f, max(pitch, 0.05), surf.n)
    curve = SurfaceCurve(points, True, near)
    inside = region_inside(v, f, points)
    ref = np.vstack([curve.p, surf.v[inside]])
    reach = depth + 0.4
    lo, shape = _grid(ref, reach, pitch)
    spots = np.vstack([curve.p, sdf.sample_surface(surf.v, f[inside[f].any(axis=1)], 2 * pitch)[0]])
    nodes = np.argwhere(_near_nodes(spots, lo, pitch, shape, reach))
    # which sign of the lateral distance is the inside
    lat, k = curve.lateral(surf.v)
    m = inside & (np.abs(lat) < 1)
    sign = 1.0 if (lat[m] > 0).mean() >= 0.5 else -1.0
    keep = inside.astype(float)
    # one layer of faces only: the side of a thin wall that the curve lies on
    front = Nearest(surf.v, f[(inside[f].any(axis=1)) | _touch(surf, f, curve)], max(pitch, 0.05), surf.n)
    field = np.full(shape, np.float32(1.0))
    step = 400_000
    for s in range(0, len(nodes), step):
        ix = nodes[s:s + step]
        q = ix * pitch + lo
        dist, face, bary = front.query(q)
        foot = front.interpolate(front.v, face, bary)
        normal = front.interpolate(front.n, face, bary)
        up = np.where(np.einsum("ij,ij->i", q - foot, normal) < 0, -dist, dist)
        lat, k = curve.lateral(q)
        lat *= sign
        soft = front.interpolate(keep, face, bary)
        across = np.where(np.abs(lat) < 0.6, -lat, np.where(soft > 0.5, -0.6, 0.6))
        field[tuple(ix.T)] = np.maximum(np.maximum(up - 0.3, -depth - up), across)
        progress(0.1 + 0.6 * min(1, (s + step) / len(nodes)), "Following the surface")
    sv, sf = sdf.extract_surface(sdf.Grid(field, lo, pitch))
    if not len(sf):
        raise CurveError("The curve does not enclose anything to cut.")
    part = topology.face_components(sf)
    vol = np.bincount(part, topology.signed_volumes(sv, sf))
    return sv, sf[(vol > 0.05 * vol.max())[part]]


def _touch(surf, f, curve):
    lat, k = curve.lateral(surf.v)
    m = (np.abs(lat) < 1.0) & (np.einsum("ij,ij->i", surf.n, curve.n[k]) > 0)
    return m[f].any(axis=1)


def border_loops(v, f, inside, smooth_mm=0.4, spacing=0.3):
    """Smooth closed lines around the vertices marked `inside`, longest first."""
    import networkx as nx
    a = inside[f]
    mixed = f[a.any(axis=1) & ~a.all(axis=1)]
    g = nx.Graph()
    pos = {}
    for tri in mixed.tolist():
        ends = []
        for x, y in ((0, 1), (1, 2), (2, 0)):
            p, q = tri[x], tri[y]
            if inside[p] != inside[q]:
                key = (min(p, q), max(p, q))
                pos[key] = (v[p].astype(float) + v[q]) / 2
                ends.append(key)
        g.add_edge(*ends)
    out = []
    for c in nx.connected_components(g):
        cyc = nx.cycle_basis(g.subgraph(c))
        if not cyc:
            continue
        loop = np.array([pos[k] for k in max(cyc, key=len)])
        if len(loop) < 8:
            continue
        p = resample(loop, True, 0.1)
        sigma = smooth_mm / 0.1
        p = np.stack([ndimage.gaussian_filter1d(p[:, k], sigma, mode="wrap") for k in range(3)], 1)
        out.append(resample(p, True, spacing))
    if not out:
        raise CurveError("No closed border was found.")
    return sorted(out, key=lambda p: -topology.loop_length(p, np.arange(len(p))))

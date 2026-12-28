"""
Signed distance grids and voxel remeshing.

Distances near the surface are exact point-to-triangle distances, not voxel
counts, so the remeshed surface stays within a small fraction of the voxel
size. Inside/outside comes from winding numbers along grid lines, so
overlapping closed parts merge into one solid.
"""
from dataclasses import dataclass

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

MAX_VOXELS = 220_000_000


class GridTooLarge(ValueError):
    pass


@dataclass
class Grid:
    field: np.ndarray    # float32 signed distance in mm, negative inside, clamped to +-band
    origin: np.ndarray
    pitch: float


def _expand(counts):
    """For counts [2, 3] return group ids [0,0,1,1,1] and positions [0,1,0,1,2]."""
    group = np.repeat(np.arange(len(counts)), counts)
    start = np.repeat(np.cumsum(counts) - counts, counts)
    return group, np.arange(len(group)) - start


def inside_mask(v, f, origin, pitch, shape):
    """Winding number > 0 at every grid node, by scanning lines along z."""
    # A tiny, unequal shift keeps grid lines off vertices and edges.
    shift = np.array([1.2345e-4, 2.7183e-4]) * pitch
    t = (v[f].astype(np.float64) - origin)
    t[:, :, :2] -= shift
    t /= pitch
    lo = np.maximum(np.ceil(t[:, :, :2].min(axis=1)), 0).astype(np.int64)
    hi = np.minimum(np.floor(t[:, :, :2].max(axis=1)), np.array(shape[:2]) - 1).astype(np.int64)
    n = np.maximum(hi - lo + 1, 0)
    count = n[:, 0] * n[:, 1]
    delta = np.zeros((shape[0], shape[1], shape[2] + 1), np.int16)
    d1, d2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    det = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    use = np.flatnonzero((count > 0) & (det != 0))
    # work in batches so that a few huge triangles cannot exhaust memory
    batches = np.cumsum(count[use]) // 5_000_000
    for b in np.unique(batches):
        tri = use[batches == b]
        g, k = _expand(count[tri])
        g = tri[g]
        x = lo[g, 0] + k // n[g, 1]
        y = lo[g, 1] + k % n[g, 1]
        px, py = x - t[g, 0, 0], y - t[g, 0, 1]
        u = (px * d2[g, 1] - py * d2[g, 0]) / det[g]
        w = (d1[g, 0] * py - d1[g, 1] * px) / det[g]
        hit = (u >= 0) & (w >= 0) & (u + w <= 1)
        g, x, y, u, w = g[hit], x[hit], y[hit], u[hit], w[hit]
        z = t[g, 0, 2] + u * d1[g, 2] + w * d2[g, 2]
        z = np.clip(np.ceil(z), 0, shape[2]).astype(np.int64)
        # entering the solid going up means crossing a downward-facing triangle
        np.add.at(delta, (x, y, z), np.where(det[g] < 0, 1, -1).astype(np.int16))
    np.cumsum(delta, axis=2, out=delta)
    return delta[:, :, :-1] > 0


def sample_surface(v, f, spacing):
    """Points covering every triangle no further than about `spacing` apart, with their face index."""
    t = v[f].astype(np.float64)
    longest = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1))
    n = np.maximum(np.ceil(longest / spacing), 1).astype(np.int64)
    # Centres of k x k sub-triangles. They never lie on an edge, so neighbouring
    # triangles do not produce the same point twice.
    pts, idx = [t[n == 1].mean(axis=1)], [np.flatnonzero(n == 1)]
    for k in np.unique(n[n > 1]):
        sel = np.flatnonzero(n == k)
        i, j = (x.reshape(-1) for x in np.meshgrid(np.arange(k), np.arange(k), indexing="ij"))
        up, down = i + j < k, i + j < k - 1
        a = np.concatenate([i[up] + 1 / 3, i[down] + 2 / 3]) / k
        b = np.concatenate([j[up] + 1 / 3, j[down] + 2 / 3]) / k
        c = 1 - a - b
        for s in range(0, len(sel), max(1, 4_000_000 // len(a))):
            part = sel[s:s + max(1, 4_000_000 // len(a))]
            tt = t[part]
            pts.append((tt[:, None, 0] * c[None, :, None] + tt[:, None, 1] * a[None, :, None]
                        + tt[:, None, 2] * b[None, :, None]).reshape(-1, 3))
            idx.append(np.repeat(part, len(a)))
    return np.concatenate(pts), np.concatenate(idx)


def point_triangle_distance(p, t):
    """Distance from p[i] to triangle t[i] (Ericson, Real-Time Collision Detection 5.1.5)."""
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    dot = lambda x, y: np.einsum("ij,ij->i", x, y)
    ab, ac, bc = b - a, c - a, c - b

    def to_segment(o, d):
        s = np.clip(dot(p - o, d) / np.maximum(dot(d, d), 1e-300), 0, 1)
        return dot(p - o - s[:, None] * d, p - o - s[:, None] * d)

    best = np.minimum(np.minimum(to_segment(a, ab), to_segment(a, ac)), to_segment(b, bc))
    n = np.cross(ab, ac)
    nn = np.maximum(dot(n, n), 1e-300)
    ap = p - a
    u, w = dot(np.cross(ap, ac), n) / nn, dot(np.cross(ab, ap), n) / nn
    over = (u >= 0) & (w >= 0) & (u + w <= 1)
    return np.sqrt(np.where(over, dot(ap, n) ** 2 / nn, best))


def signed_distance_grid(v, f, pitch, band=None, progress=lambda x, m="": None) -> Grid:
    """Distance field of a closed mesh, exact within `band` mm of the surface."""
    band = band or 2.0 * pitch
    used = v[np.unique(f)]
    pad = band + 2 * pitch
    origin = np.floor((used.min(axis=0) - pad) / pitch).astype(np.float64) * pitch
    shape = tuple(int(x) for x in np.ceil((used.max(axis=0) + pad - origin) / pitch).astype(int) + 1)
    total = int(np.prod(shape, dtype=np.int64))
    if total > MAX_VOXELS:
        fit = pitch * (total / MAX_VOXELS) ** (1 / 3)
        raise GridTooLarge(f"A {pitch:g} mm voxel size needs {total / 1e6:.0f} million voxels for this object. "
                           f"Use {np.ceil(fit * 100) / 100:.2f} mm or larger.")
    progress(0.05, "Finding inside and outside")
    inside = inside_mask(v, f, origin, pitch, shape)

    progress(0.2, "Sampling the surface")
    pts, face = sample_surface(v, f, pitch * 0.75)
    near = np.zeros(shape, bool)
    cell = np.round((pts - origin) / pitch).astype(np.int64)
    near[cell[:, 0], cell[:, 1], cell[:, 2]] = True
    # every node within `band` (plus the rounding of the samples) of the surface
    if band <= 3 * pitch:
        near = ndimage.binary_dilation(near, iterations=int(np.ceil(band / pitch)),
                                       structure=np.ones((3, 3, 3), bool))
    else:
        near = ndimage.distance_transform_edt(~near) <= band / pitch + 1

    field = np.where(inside, np.float32(-band), np.float32(band))
    nodes = np.argwhere(near)
    tree = cKDTree(pts)
    tris = v[f].astype(np.float64)
    step = 400_000
    for s in range(0, len(nodes), step):
        idx = nodes[s:s + step]
        p = idx * pitch + origin
        _, nn = tree.query(p, k=min(6, len(pts)), workers=-1)
        nn = nn.reshape(len(p), -1)
        d = np.full(len(p), np.inf)
        for k in range(nn.shape[1]):
            d = np.minimum(d, point_triangle_distance(p, tris[face[nn[:, k]]]))
        # never exactly zero, so that the sign from the inside test always survives
        d = np.clip(d, 1e-4 * pitch, band)
        i, j, k = idx.T
        field[i, j, k] = np.where(inside[i, j, k], -d, d)
        progress(0.25 + 0.5 * min(1, (s + step) / len(nodes)), "Measuring distances")
    return Grid(field, origin, pitch)


def extract_surface(grid: Grid, level=0.0):
    """Iso-surface at `level` mm (positive = outside the original surface)."""
    from skimage.measure import marching_cubes
    f = grid.field
    if not f.min() < level < f.max():
        return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int64)
    # Values equal to the level create zero-size triangles; move them off by a hair.
    f = np.where(np.abs(f - level) < 1e-4 * grid.pitch, np.float32(level + 1e-4 * grid.pitch), f)
    v, t, _, _ = marching_cubes(f, level=level, allow_degenerate=False)
    return (v * grid.pitch + grid.origin).astype(np.float32), t.astype(np.int64)


def voxel_remesh(v, f, pitch, progress=lambda x, m="": None):
    grid = signed_distance_grid(v, f, pitch, progress=progress)
    progress(0.8, "Building the new surface")
    return extract_surface(grid)

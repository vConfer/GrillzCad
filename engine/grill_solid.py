"""
Watertight grill body built from a tooth scan.

outer surface = iso-surface at `thickness` mm from the teeth (distance field)
grill         = outer solid minus the teeth, optionally trimmed at the gum line

A distance field is used instead of pushing vertices along normals because
normal offsets self-intersect between teeth and in concave areas, which
breaks the booleans needed to cut seats.
"""
import numpy as np
import trimesh
from scipy import ndimage

from engine.manifold_ops import to_manifold, to_trimesh


def offset_surface(mesh: trimesh.Trimesh, thickness=1.0, pitch=0.1, smooth_iterations=10):
    from skimage.measure import marching_cubes

    pad = thickness + 4 * pitch
    lo = mesh.bounds[0] - pad
    hi = mesh.bounds[1] + pad
    shape = np.ceil((hi - lo) / pitch).astype(int) + 1

    # Occupancy of the teeth on the grid: surface voxels, then the enclosed
    # inside filled on our own grid (trimesh's fill can leave bubbles).
    vox = mesh.voxelized(pitch=pitch)
    occ = np.zeros(shape, dtype=bool)
    idx = np.round((vox.points - lo) / pitch).astype(int)
    idx = idx[np.all((idx >= 0) & (idx < shape), axis=1)]
    occ[idx[:, 0], idx[:, 1], idx[:, 2]] = True
    occ = ndimage.binary_fill_holes(occ)

    dist = ndimage.distance_transform_edt(~occ) * pitch
    dist = ndimage.gaussian_filter(dist, sigma=0.7)

    verts, faces, _, _ = marching_cubes(
        dist, level=thickness, spacing=(pitch,) * 3, allow_degenerate=False
    )
    outer = trimesh.Trimesh(vertices=verts + lo, faces=faces, process=True)
    outer.fix_normals()

    if smooth_iterations:
        trimesh.smoothing.filter_taubin(outer, iterations=smooth_iterations)

    # keep the outermost piece (largest by bounding box)
    parts = outer.split(only_watertight=False)
    if len(parts) > 1:
        outer = max(parts, key=lambda p: np.prod(p.extents))
    if not outer.is_watertight:
        raise ValueError("Offset surface is not closed; try a smaller --voxel pitch")
    return outer


def make_grill_solid(
    teeth: trimesh.Trimesh,
    thickness=1.0,
    pitch=0.1,
    trim_axis=None,
    trim_height=None,
):
    """
    teeth: watertight tooth / stone-model mesh (mm).
    trim_axis, trim_height: keep only material where
        dot(p, trim_axis) >= dot(min_point, trim_axis) + trim_height,
    i.e. cut the grill off `trim_height` mm above the lowest point along the
    axis. GUESS: real scans need a proper gum-line curve; a plane is v1.
    Returns (grill_mesh, outer_surface_mesh).
    """
    outer = offset_surface(teeth, thickness=thickness, pitch=pitch)
    grill = to_manifold(outer) - to_manifold(teeth)

    if trim_axis is not None and trim_height is not None:
        axis = np.asarray(trim_axis, dtype=float)
        axis /= np.linalg.norm(axis)
        base = float((teeth.vertices @ axis).min())
        grill = grill.trim_by_plane(axis.tolist(), base + trim_height)

    return to_trimesh(grill), outer

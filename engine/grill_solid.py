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


def crop_mesh(mesh, plane_normal, plane_value):
    """Keep the part of `mesh` where dot(p, plane_normal) >= plane_value (works on open scans)."""
    n = np.asarray(plane_normal, dtype=float)
    n /= np.linalg.norm(n)
    keep = (mesh.vertices[mesh.faces] @ n).max(axis=1) >= plane_value
    out = mesh.submesh([np.flatnonzero(keep)], append=True)
    out.remove_unreferenced_vertices()
    return out


def _round_intersect(a, b, r):
    """Intersection of two SDF-like fields (negative inside) with a rounded fillet of radius r."""
    return np.minimum(-r, np.maximum(a, b)) + np.sqrt(np.maximum(a + r, 0) ** 2 + np.maximum(b + r, 0) ** 2)


def _add_hull(field, points, lo, pitch, keep_out, blend=0.5):
    """Smooth union of field with the convex hull of points, kept where keep_out < 0."""
    from scipy.spatial import ConvexHull
    eq = ConvexHull(points).equations  # n.x + d <= 0 inside
    a = np.floor((points.min(axis=0) - 2 * blend - lo) / pitch).astype(int)
    b = np.ceil((points.max(axis=0) + 2 * blend - lo) / pitch).astype(int) + 1
    a = np.maximum(a, 0)
    b = np.minimum(b, field.shape)
    sl = tuple(slice(i, j) for i, j in zip(a, b))
    g = np.stack(np.meshgrid(*[np.arange(i, j) for i, j in zip(a, b)], indexing="ij"), -1) * pitch + lo
    hull = (g @ eq[:, :3].T + eq[:, 3]).max(axis=-1)
    hull = np.maximum(hull, keep_out[sl])
    f = field[sl]
    h = np.clip(0.5 + 0.5 * (hull - f) / blend, 0, 1)  # polynomial smooth-min
    field[sl] = hull * (1 - h) + f * h - blend * h * (1 - h)
    return field


def band_solid_open(scan: trimesh.Trimesh, thickness=1.0, fit_gap=0.05, pitch=0.1,
                    vertex_field=None, edge_smooth=0.6, edge_round=None, webs=()):
    """
    Grill body for an OPEN scan surface (intraoral scan: teeth + gums, no back).

    Builds a signed distance to the scan from its face normals (positive on the
    air side) and keeps the band fit_gap <= d <= fit_gap + thickness as a solid.
    The scan's normals must point out of the teeth, which is how scanners export.

    vertex_field: optional per-vertex value on the scan (mm, > 0 where the grill
    goes). The grill is clipped at its zero contour, smoothed over edge_smooth mm,
    with the rim rounded by edge_round mm (default 0.4 * thickness).
    webs: point sets whose convex hulls are added as solid metal on the air
    side (e.g. across the back of a gap), blended smoothly into the band.
    """
    from skimage.measure import marching_cubes

    pad = thickness + fit_gap + 6 * pitch
    lo = scan.bounds[0] - pad
    hi = scan.bounds[1] + pad
    shape = np.ceil((hi - lo) / pitch).astype(int) + 1

    # dense surface samples carry position + normal into the grid
    count = int(scan.area / (pitch * pitch) * 4) + 1000
    pts, fid = trimesh.sample.sample_surface(scan, count)
    nrm = scan.face_normals[fid]
    val = None
    if vertex_field is not None:
        bary = trimesh.triangles.points_to_barycentric(scan.triangles[fid], pts)
        val = np.einsum("ij,ij->i", bary, np.asarray(vertex_field, float)[scan.faces[fid]])
    idx = np.floor((pts - lo) / pitch).astype(int)
    flat = np.ravel_multi_index(idx.T, shape)
    order = np.argsort(flat)
    flat, pts, nrm = flat[order], pts[order], nrm[order]
    if val is not None:
        val = val[order]
    uniq, start_idx, counts = np.unique(flat, return_index=True, return_counts=True)
    surf_pt = np.add.reduceat(pts, start_idx) / counts[:, None]
    surf_n = np.add.reduceat(nrm, start_idx)
    surf_n /= np.maximum(np.linalg.norm(surf_n, axis=1, keepdims=True), 1e-9)
    surf_v = np.add.reduceat(val, start_idx) / counts if val is not None else None

    occ = np.zeros(shape, dtype=bool)
    occ.flat[uniq] = True
    # map voxel -> row in surf arrays
    lookup = np.full(occ.size, -1, dtype=np.int64)
    lookup[uniq] = np.arange(len(uniq))

    dist, inds = ndimage.distance_transform_edt(~occ, return_indices=True)
    nearest_flat = np.ravel_multi_index(inds.reshape(3, -1), shape)
    del inds
    row = lookup[nearest_flat]
    grid = np.indices(shape).reshape(3, -1).T * pitch + lo
    to_p = grid - surf_pt[row]
    signed = np.einsum("ij,ij->i", to_p, surf_n[row])
    # exact-ish distance with sign from the nearest surface normal
    udist = np.linalg.norm(to_p, axis=1).reshape(shape)
    sdist = np.sign(signed).reshape(shape) * udist
    vox_v = surf_v[row].reshape(shape) if surf_v is not None else None
    del grid, to_p, signed, row

    # Smooth for a clean surface, but never let smoothing across a sign flip
    # (far from the scan, or past its open edges) invent material.
    sdist = ndimage.gaussian_filter(sdist, sigma=1.2)
    field = np.maximum(fit_gap - sdist, sdist - (fit_gap + thickness))
    field = np.maximum(field, udist - (fit_gap + thickness + 2 * pitch))
    if vox_v is not None:
        # a smooth, rounded rim instead of one that follows the scan triangles
        # (never smooth across a narrow cut such as the front-teeth gap)
        vox_v = np.minimum(ndimage.gaussian_filter(vox_v, sigma=edge_smooth / pitch),
                           ndimage.gaussian_filter(vox_v, sigma=0.25 / pitch) + 0.2)
        r = 0.4 * thickness if edge_round is None else edge_round
        field = _round_intersect(field, -vox_v, r)
    for pts_w in webs:
        field = _add_hull(field, pts_w, lo, pitch, fit_gap - sdist, blend=0.8 * thickness)
    verts, faces, _, _ = marching_cubes(field, level=0.0, spacing=(pitch,) * 3, allow_degenerate=False)
    shell = trimesh.Trimesh(vertices=verts + lo, faces=faces, process=True)
    trimesh.smoothing.filter_taubin(shell, iterations=20)
    parts = shell.split(only_watertight=True)
    if not len(parts):
        raise ValueError("Could not build a closed grill from the scan; try a smaller voxel pitch")
    # keep every real piece (a clipped gap can split the band; connectors join it later)
    big = max(q.volume for q in parts)
    parts = [q for q in parts if q.volume > 0.05 * big]
    for q in parts:
        q.fix_normals()
    return parts[0] if len(parts) == 1 else trimesh.util.concatenate(parts)


def _sub_field(mesh, face_keep, field):
    """Submesh of the kept faces, with the matching per-vertex field values."""
    uniq, inv = np.unique(mesh.faces[face_keep].reshape(-1), return_inverse=True)
    sub = trimesh.Trimesh(mesh.vertices[uniq], inv.reshape(-1, 3), process=False)
    return sub, np.asarray(field)[uniq]


def make_grill_solid(
    teeth: trimesh.Trimesh,
    thickness=1.0,
    pitch=0.1,
    trim_axis=None,
    trim_height=None,
    crown_height=None,
    view=None,
    front_depth=None,
    fit_gap=0.05,
    region_faces=None,
    region_field=None,
    webs=(),
):
    """
    teeth: teeth / stone-model mesh (mm). Watertight models are offset and
        the teeth subtracted exactly; open scans use band_solid_open.
    trim_axis: unit-ish vector pointing from the gums to the biting edge.
    trim_height: keep material >= this many mm above the lowest point along
        trim_axis (gum-line cut as a plane, GUESS: a real gum line is a curve).
    crown_height: alternative to trim_height, measured down from the most
        incisal point: keep the top `crown_height` mm of the teeth.
    view, front_depth: keep only the front of the arch, `front_depth` mm back
        from the front-most point along `view` (e.g. just the 6 front teeth).
    region_faces: optional boolean face mask (e.g. the crowns of the chosen
        teeth from gum_line.segment_front_teeth); the grill is built over
        exactly that part of the scan and follows its border (the gum line).
    region_field: optional per-vertex field on teeth (mm, > 0 inside, see
        gum_line.region_field). Used instead of region_faces: the grill edge
        follows its zero contour, smoothed and rounded.
    Returns (grill_mesh, outer_surface_mesh_or_None).
    """
    if region_field is not None:
        f = np.asarray(region_field, float)
        keep = f[teeth.faces].max(axis=1) > -(thickness + 1.5)
        region, rf = _sub_field(teeth, keep, f)
        grill = to_manifold(band_solid_open(region, thickness, fit_gap, pitch, vertex_field=rf, webs=webs))
        return to_trimesh(grill), None
    if region_faces is not None:
        region = teeth.submesh([np.flatnonzero(region_faces)], append=True)
        grill = to_manifold(band_solid_open(region, thickness, fit_gap, pitch))
        return to_trimesh(grill), None

    planes = []
    if trim_axis is not None and (trim_height is not None or crown_height is not None):
        a = np.asarray(trim_axis, dtype=float)
        a /= np.linalg.norm(a)
        along = teeth.vertices @ a
        cut = along.min() + trim_height if trim_height is not None else along.max() - crown_height
        planes.append((a, float(cut)))
    if view is not None and front_depth is not None:
        v = np.asarray(view, dtype=float)
        v /= np.linalg.norm(v)
        planes.append((v, float((teeth.vertices @ v).max() - front_depth)))

    if teeth.is_watertight:
        outer = offset_surface(teeth, thickness=thickness, pitch=pitch)
        grill = to_manifold(outer) - to_manifold(teeth)
    else:
        # crop the scan first (with a margin) so the voxel grid stays small
        region = teeth
        margin = thickness + 1.0
        for n, value in planes:
            region = crop_mesh(region, n, value - margin)
        outer = None
        grill = to_manifold(band_solid_open(region, thickness, fit_gap, pitch))

    for n, value in planes:
        grill = grill.trim_by_plane(n.tolist(), value)

    return to_trimesh(grill), outer

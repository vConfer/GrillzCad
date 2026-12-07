"""
Stone layout on the front of a grill.

1. Find the front (facial) surface seen from the view direction.
2. Pack stones with an advancing front: each new stone nests in the pocket
   between two placed stones, giving hex rows that follow the curvature.
Every stone keeps `edge_margin` mm between its girdle and the edge of the
front surface, and `gap` mm between neighbouring girdles (measured in 3D).
"""
import numpy as np
import trimesh
from scipy.spatial import cKDTree

from engine.visibility_classifier import estimate_visibility_axis, visible_faces_per_face


def front_faces(mesh, direction=None, normal_threshold=0.35, axis=None, exclude=None):
    """
    direction: known front direction (towards the viewer).
    axis: front/back axis with unknown sign; the side with more visible area wins.
    exclude: optional boolean mask of faces that may never hold stones.
    """
    def visible(d):
        faces = visible_faces_per_face(mesh, d, normal_threshold)
        if exclude is not None:
            faces = [f for f in faces if not exclude[f]]
        return faces

    if direction is not None:
        d = np.asarray(direction, dtype=float)
        d /= np.linalg.norm(d)
        return visible(d), d

    if axis is None:
        axis = estimate_visibility_axis(mesh)
    axis = np.asarray(axis, dtype=float)
    axis /= np.linalg.norm(axis)
    best = None
    for d in (axis, -axis):
        faces = visible(d)
        area = float(mesh.area_faces[faces].sum()) if faces else 0.0
        if best is None or area > best[0]:
            best = (area, faces, d)
    return best[1], best[2]


def arch_front_faces(mesh, view, up, center_back=25.0, normal_threshold=0.3, exclude=None):
    """
    Front faces of a curved arch: faces turned outward from the arch centre
    (a point center_back mm behind the front, on the arch's mid line) and not
    hidden along that outward direction. Unlike one global view direction,
    this also covers the sides of the canines and the faces next to a gap.
    """
    v = np.asarray(view, float) / np.linalg.norm(view)
    u = np.asarray(up, float) / np.linalg.norm(up)
    c = mesh.triangles_center
    side = np.cross(u, v)
    center = np.median(c @ side) * side + ((c @ v).max() - center_back) * v
    radial = c - center
    radial -= np.outer(radial @ u, u)
    radial /= np.maximum(np.linalg.norm(radial, axis=1, keepdims=True), 1e-9)
    facing = np.einsum("ij,ij->i", mesh.face_normals, radial) > normal_threshold
    if exclude is not None:
        facing &= ~exclude
    idx = np.flatnonzero(facing)
    if len(idx) == 0:
        return []
    eps = 1e-3 * float(np.linalg.norm(mesh.extents))
    hit = mesh.ray.intersects_any(ray_origins=c[idx] + radial[idx] * eps, ray_directions=radial[idx])
    return [int(f) for f in idx[~hit]]


def boundary_points(submesh, step=0.05):
    edges = submesh.edges_sorted
    uniq, counts = np.unique(edges, axis=0, return_counts=True)
    boundary = uniq[counts == 1]
    pts = []
    for a, b in boundary:
        pa, pb = submesh.vertices[a], submesh.vertices[b]
        n = max(1, int(np.ceil(np.linalg.norm(pb - pa) / step)))
        t = np.linspace(0, 1, n + 1)[:, None]
        pts.append(pa + (pb - pa) * t)
    if not pts:
        return np.zeros((0, 3))
    return np.vstack(pts)


def smoothed_normal(submesh, vtree, point, radius):
    idx = vtree.query_ball_point(point, radius)
    if not idx:
        _, i = vtree.query(point)
        idx = [i]
    n = submesh.vertex_normals[idx].mean(axis=0)
    return n / np.linalg.norm(n)


def layout_stones(
    grill,
    stone,
    gap=0.15,
    edge_margin=0.3,
    girdle_depth=None,
    direction=None,
    normal_threshold=0.35,
    pitch=None,
    axis=None,
    exclude=None,
):
    """
    Returns (stones, design_submesh, view_direction).
    Each stone: dict with surface point, normal, girdle centre, diameter.
    girdle_depth: how far the girdle centre sits below the metal surface
        (default: 0.15 * diameter, which puts the table roughly flush).
    pitch: centre-to-centre spacing; default diameter + gap.
    """
    faces, direction = front_faces(grill, direction, normal_threshold, axis=axis, exclude=exclude)
    if not faces:
        return [], None, direction

    design = grill.submesh([faces], append=True)
    stones = pack_on_design(design, stone, gap, edge_margin, girdle_depth, direction, pitch)
    return stones, design, direction


def _advancing_front(design, vtree, btree, cand, normals, girdles, cand_v, cand_u,
                     r, edge_margin, girdle_depth, pitch, diameter, origin, u_axis, v_axis):
    """
    Pave packing that follows the surface.

    Stones are added one at a time. The preferred spot for the next stone is a
    "pocket": the point touching two neighbouring stones at exactly `pitch`,
    which is what builds hex rows. Pockets are computed exactly and projected
    onto the surface; the dense surface samples are only used to start a new
    patch or to fill where no pocket fits. Pockets are taken bottom row first.
    """
    tol = 0.003
    placed_g, placed = [], []
    taken = np.zeros(len(cand), dtype=bool)
    pockets = []  # (v, u, surface_point, normal, girdle)

    def far_enough(g):
        if not placed_g:
            return True
        return np.min(np.linalg.norm(np.asarray(placed_g) - g, axis=1)) >= pitch - tol

    def inside(p):
        return btree is None or btree.query(p)[0] >= r + edge_margin - tol

    def make_from_point(p_guess):
        closest, _, _ = design.nearest.on_surface([p_guess])
        p = closest[0]
        n = smoothed_normal(design, vtree, p, r)
        return p, n, p - n * girdle_depth

    def add(p, n, g):
        placed_g.append(g)
        placed.append({
            "surface_point": p.tolist(),
            "normal": n.tolist(),
            "girdle_center": g.tolist(),
            "diameter": float(diameter),
        })
        G = np.asarray(placed_g)
        d = np.linalg.norm(G[:-1] - g, axis=1) if len(G) > 1 else np.zeros(0)
        for j in np.flatnonzero(d <= pitch * 1.12):
            gj = G[j]
            nj = np.asarray(placed[j]["normal"])
            m = (g + gj) / 2
            half = np.linalg.norm(gj - g) / 2
            h2 = pitch * pitch - half * half
            if h2 <= 0:
                continue
            t = np.cross(n + nj, gj - g)
            t /= np.linalg.norm(t)
            for sgn in (1, -1):
                guess = m + sgn * t * np.sqrt(h2) + (n + nj) / 2 * girdle_depth
                pp, pn, pg = make_from_point(guess)
                rel = pp - origin
                pockets.append((float(rel @ v_axis), float(rel @ u_axis), pp, pn, pg))
        # invalidate nearby samples
        near = np.linalg.norm(girdles - g, axis=1) < pitch - tol
        taken[near] = True

    while True:
        # 1. best pocket (lowest row first)
        pockets.sort(key=lambda x: (round(x[0] / (pitch * 0.25)), x[1]))
        placed_one = False
        keep = []
        for item in pockets:
            if not placed_one and far_enough(item[4]) and inside(item[2]):
                add(item[2], item[3], item[4])
                placed_one = True
                continue
            if far_enough(item[4]):
                keep.append(item)
        pockets[:] = keep if placed_one else []
        if placed_one:
            continue

        # 2. no pocket fits: next free sample in scanline order
        free = np.flatnonzero(~taken)
        found = False
        for i in free:
            taken[i] = True
            if far_enough(girdles[i]):
                add(cand[i], normals[i], girdles[i])
                found = True
                break
        if not found:
            break

    return placed


def pack_on_design(design, stone, gap=0.15, edge_margin=0.3, girdle_depth=None, direction=None, pitch=None):
    """Pack stones on a front surface mesh (see module docstring)."""
    direction = np.asarray(direction, dtype=float)
    r = stone.radius
    if girdle_depth is None:
        girdle_depth = 0.15 * stone.diameter
    if pitch is None:
        pitch = stone.diameter + gap

    bpts = boundary_points(design)
    btree = cKDTree(bpts) if len(bpts) else None
    vtree = cKDTree(design.vertices)

    # Dense candidates on the front surface, visited row by row as seen from
    # the front (bottom to top, left to right).
    cand, _ = trimesh.sample.sample_surface_even(
        design, count=int(design.area / (pitch * pitch) * 150) + 50, radius=pitch / 12
    )
    up = np.array([0.0, 0.0, 1.0]) if abs(direction[2]) < 0.9 else np.array([0.0, 1.0, 0.0])
    u_axis = np.cross(up, direction)
    u_axis /= np.linalg.norm(u_axis)
    v_axis = np.cross(direction, u_axis)
    rel = cand - cand.mean(axis=0)
    row = np.floor((rel @ v_axis) / (pitch * 0.1))
    order = np.lexsort((rel @ u_axis, row))
    cand = cand[order]

    # Keep candidates whose girdle stays `edge_margin` inside the front surface.
    if btree is not None:
        ok = btree.query(cand)[0] >= r + edge_margin
        cand = cand[ok]
    if len(cand) == 0:
        return []

    normals = np.array([smoothed_normal(design, vtree, p, r) for p in cand])
    girdles = cand - normals * girdle_depth

    stones = _advancing_front(
        design, vtree, btree, cand, normals, girdles, rel @ v_axis, rel @ u_axis,
        r, edge_margin, girdle_depth, pitch, stone.diameter, cand.mean(axis=0), u_axis, v_axis,
    )

    return stones

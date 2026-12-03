"""
Metal that holds the stones: shared pave prongs, or bezels.

Prongs are straight posts with a round bead on top, as modelled for casting;
the setter pushes them over the stone after casting.
"""
import itertools

import numpy as np
from scipy.spatial import cKDTree
import manifold3d

from engine.manifold_ops import place


def _closest_on_surface(surface, points):
    closest, _, tri = surface.nearest.on_surface(points)
    return closest, surface.face_normals[tri]


def pave_prong_positions(stones, surface, stone_radius, prong_radius, gap):
    """
    Shared prongs:
    - one prong in the gap at the centre of every triangle of neighbouring
      stones (each prong holds 3 stones)
    - stones left with fewer than `min_prongs` get extra prongs on their open
      side (edge stones)
    Returns (points_on_surface, normals, radii).
    """
    if len(stones) == 0:
        return np.zeros((0, 3)), np.zeros((0, 3))

    pts = np.array([s["surface_point"] for s in stones])
    nrm = np.array([s["normal"] for s in stones])
    pitch = 2 * stone_radius + gap
    tree = cKDTree(pts)
    neighbours = [set(tree.query_ball_point(p, pitch * 1.3)) - {i} for i, p in enumerate(pts)]

    overlap = 0.04          # how far a prong reaches over the girdle
    max_radius = prong_radius * 1.6

    prongs, radii = [], []
    for i, nb in enumerate(neighbours):
        for j, k in itertools.combinations(sorted(nb), 2):
            if i < j < k and k in neighbours[j]:
                c = pts[[i, j, k]].mean(axis=0)
                far = np.max(np.linalg.norm(pts[[i, j, k]] - c, axis=1))
                # grow the prong in loose pockets so it still reaches all 3 stones
                rad = max(prong_radius, far - stone_radius + overlap)
                if rad <= max_radius and all(np.linalg.norm(c - q) >= prong_radius * 1.5 for q in prongs):
                    prongs.append(c)
                    radii.append(rad)

    reach = stone_radius + prong_radius * 0.6

    # edge stones: make sure each stone has at least 3 prongs (4 if alone)
    for i, p in enumerate(pts):
        n = nrm[i]
        existing = [
            q for q, rq in zip(prongs, radii)
            if np.linalg.norm(q - p) - rq <= stone_radius + overlap * 0.5
        ]
        need = (4 if not neighbours[i] else 3) - len(existing)
        if need <= 0:
            continue
        t1 = np.cross(n, [0, 0, 1.0])
        if np.linalg.norm(t1) < 1e-6:
            t1 = np.cross(n, [0, 1.0, 0])
        t1 /= np.linalg.norm(t1)
        t2 = np.cross(n, t1)

        def ang(q):
            d = q - p
            return np.arctan2(d @ t2, d @ t1)

        others = np.delete(pts, i, axis=0)
        all_prongs = np.array(prongs) if prongs else np.zeros((0, 3))
        options = []
        for a in np.linspace(0, 2 * np.pi, 36, endpoint=False):
            q = p + reach * (np.cos(a) * t1 + np.sin(a) * t2)
            if len(others) and np.min(np.linalg.norm(others - q, axis=1)) < reach - 1e-6:
                continue  # would sit on another stone
            if len(all_prongs) and np.min(np.linalg.norm(all_prongs - q, axis=1)) < prong_radius * 2.4:
                continue  # merges with an existing prong
            options.append((a, q))

        taken = [ang(q) for q in existing]
        while need > 0 and options:
            def spread(a):
                if not taken:
                    return np.pi
                return min(abs((a - b + np.pi) % (2 * np.pi) - np.pi) for b in taken)
            a, q = max(options, key=lambda o: spread(o[0]))
            if taken and spread(a) < np.radians(60):
                break
            prongs.append(q)
            radii.append(prong_radius)
            taken.append(a)
            need -= 1
            options = [o for o in options if np.linalg.norm(o[1] - q) >= prong_radius * 2.4]

    if not prongs:
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0)
    pts_on, normals = _closest_on_surface(surface, np.array(prongs))
    return pts_on, normals, np.array(radii)


def prong_solid(radius, height, root_depth=0.35, sections=24):
    """Post with a bead on top, local frame: +Z out of the metal surface."""
    post = manifold3d.Manifold.cylinder(height + root_depth, radius, radius, sections)
    post = post.translate([0, 0, -root_depth])
    bead = manifold3d.Manifold.sphere(radius, sections).translate([0, 0, height])
    return post + bead


def make_prongs(points, normals, radii, height):
    return [place(prong_solid(r, height), p, n) for p, n, r in zip(points, normals, radii)]


def make_bezels(stones, wall=0.3, height_above=0.3, root_depth=0.4, sections=48):
    """Solid cylinders around each stone; the seat cut later hollows them out."""
    out = []
    for s in stones:
        r = s["diameter"] / 2 + wall
        cyl = manifold3d.Manifold.cylinder(height_above + root_depth, r, r, sections)
        cyl = cyl.translate([0, 0, -root_depth])
        out.append(place(cyl, s["surface_point"], s["normal"]))
    return out

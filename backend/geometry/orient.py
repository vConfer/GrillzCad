"""Automatic orientation of dental scans and grillz. App convention: +Y = biting edge, +Z = front teeth."""
import numpy as np

from backend.geometry import topology as topo


def _min_area_rotation(p2):
    """Angle that gives the smallest bounding rectangle of 2D points."""
    from scipy.spatial import ConvexHull
    h = p2[ConvexHull(p2).vertices]
    d = np.roll(h, -1, axis=0) - h
    best = min((np.arctan2(y, x) for x, y in d),
               key=lambda a: np.ptp(h @ [np.cos(a), np.sin(a)]) * np.ptp(h @ [-np.sin(a), np.cos(a)]))
    return best


def auto_orient(v, f):
    """
    Rotation (3x3) that lays an arch flat with its front towards +Z.

    The thinnest direction becomes Y. The tightest rectangle around the arch gives
    X (across) and Z (front to back). Up is where an open scan faces; the front is
    the side where an arch has most of its surface. Both are educated guesses, so
    the interface offers quarter turns to correct them.
    """
    part = topo.face_components(f)              # scanner debris must not influence the result
    f = f[part == np.bincount(part).argmax()]
    n = topo.face_normals(v, f)
    w = np.linalg.norm(n, axis=1) / 2
    c = v[f].mean(axis=1).astype(np.float64)
    v = v[np.unique(f)].astype(np.float64)
    mean = (c * w[:, None]).sum(axis=0) / w.sum()
    _, vec = np.linalg.eigh(((c - mean) * w[:, None]).T @ (c - mean))
    up = vec[:, 0]                                  # least spread = height
    facing = n.sum(axis=0) @ up
    if abs(facing) > 0.02 * w.sum() and facing < 0:  # open scan: normals point out of the teeth
        up = -up
    elif abs(facing) <= 0.02 * w.sum() and up[np.abs(up).argmax()] < 0:
        up = -up                                    # closed mesh: keep the current up side
    x = vec[:, 2] - up * (vec[:, 2] @ up)
    x /= np.linalg.norm(x)
    z = np.cross(x, up)
    flat = np.stack([(v - mean) @ x, (v - mean) @ z], 1)
    a = _min_area_rotation(flat)
    x, z = np.cos(a) * x + np.sin(a) * z, -np.sin(a) * x + np.cos(a) * z
    # The arch opens towards the back: pick the axis with the larger lopsidedness as front-back.
    def lean(axis):
        s = (v - mean) @ axis
        return (s.max() + s.min()) / 2 / max(np.ptp(s), 1e-9)   # box centre relative to the centroid
    lx, lz = lean(x), lean(z)
    if abs(lx) > 0.02 or abs(lz) > 0.02:
        front = x if abs(lx) > abs(lz) else z
        if lean(front) > 0:
            front = -front
    else:
        front = z if np.ptp((v - mean) @ x) >= np.ptp((v - mean) @ z) else x
    side = np.cross(up, front)
    return np.stack([side, up, front])

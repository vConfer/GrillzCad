"""A synthetic dental arch for trying out the app and for tests. Not anatomically accurate."""
import manifold3d as m3
import numpy as np

# half-widths across the tooth and heights (mm), from the centre to the back
TEETH = [(4.2, 9.5, 2.6), (3.4, 8.5, 2.5), (3.8, 9.5, 3.1), (3.5, 8.0, 3.6), (3.4, 7.5, 3.8), (5.0, 7.0, 4.6)]


def _tooth(half_width, height, half_depth, segments):
    """Superellipsoid that narrows towards the biting edge front-to-back."""
    s = m3.Manifold.sphere(1.0, segments)

    def shape(p):
        p = np.asarray(p, float)
        e = 0.72
        q = np.sign(p) * np.abs(p) ** e
        q /= np.maximum((np.abs(q) ** (2 / e)).sum(axis=1), 1e-9)[:, None] ** (e / 2)
        taper = 1 - 0.35 * (q[:, 1] + 1) / 2 * (half_depth < 3.3)
        return np.stack([q[:, 0] * half_width, q[:, 1] * height * 0.75, q[:, 2] * half_depth * taper], 1)

    return s.warp_batch(shape)


def dental_arch(segments=96, gum=True):
    """12 teeth on a gum base. Closed solid, +Y = biting edge, +Z = front, about 60 mm wide."""
    a, b = 27.0, 42.0                                        # half-ellipse arch
    t = np.linspace(0, np.pi / 2, 2000)
    curve = np.stack([a * np.sin(t), b * np.cos(t)], 1)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(curve, axis=0), axis=1))]
    parts, at = [], 0.0
    for half_width, height, half_depth in TEETH:
        at += half_width
        x, z = np.interp(at, s, curve[:, 0]), np.interp(at, s, curve[:, 1])
        k = np.interp(at, s, t)
        yaw = np.degrees(np.arctan2(np.sin(k) / a, np.cos(k) / b))
        tooth = _tooth(half_width + 0.15, height, half_depth, segments)
        parts += [tooth.rotate([0, side * yaw, 0]).translate([side * x, 3.0, z]) for side in (1, -1)]
        at += half_width - 0.15
    if gum:
        ring = [m3.Manifold.sphere(1.0, 24).scale([5.2, 6.0, 5.2]).translate([sx * x, -4.0, z])
                for x, z in curve[np.searchsorted(s, np.arange(0, s[-1], 2.0)).clip(0, len(s) - 1)] for sx in (1, -1)]
        base = m3.Manifold.batch_boolean(ring, m3.OpType.Add).trim_by_plane([0, 1, 0], -7.0)
        parts.append(base)
    return m3.Manifold.batch_boolean(parts, m3.OpType.Add)

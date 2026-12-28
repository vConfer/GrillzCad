"""
Round stones, the seats they sit in, and the prongs and beads that hold them.

Local frame of a stone: the middle of the girdle is the origin and +Z points to the table.
All sizes in mm. Proportions are shares of the diameter, so a measured stone can be entered.
"""
from dataclasses import dataclass, fields

import manifold3d as m3
import numpy as np


class SettingError(ValueError):
    pass


def read_settings(cls, values):
    """Dataclass from a dict of plain values; unknown keys are ignored."""
    known = {x.name: x.type for x in fields(cls)}
    try:
        return cls(**{k: x if isinstance(x, (str, bool)) else float(x) for k, x in (values or {}).items() if k in known}).check()
    except TypeError:
        raise SettingError("The settings are not valid.") from None


def _within(obj, limits):
    for k, (lo, hi) in limits.items():
        x = getattr(obj, k)
        if not (np.isfinite(x) and lo - 1e-9 <= x <= hi + 1e-9):
            raise SettingError(f"{k.replace('_', ' ').capitalize()} must be between {lo:g} and {hi:g}.")
    return obj


@dataclass
class Gem:
    """Round brilliant. Shares of the diameter."""
    table: float = 0.57
    crown: float = 0.155
    girdle: float = 0.03
    pavilion: float = 0.43

    def check(self):
        return _within(self, dict(table=(0.3, 0.9), crown=(0.02, 0.4), girdle=(0.005, 0.15), pavilion=(0.1, 0.8)))

    @property
    def height(self):
        return self.crown + self.girdle + self.pavilion

    def mesh(self, d, arc=4):
        """57 facets with a round girdle. Returns v, f."""
        r, rt, zt, g, p = d / 2, d * self.table / 2, d * (self.crown + self.girdle / 2), d * self.girdle / 2, d * self.pavilion
        c = np.cos(np.pi / 8)
        rs = min(0.78 * r, (r + rt) / 2 / c) if rt < 0.7 * r else (r + rt) / 2
        zs = g + (zt - g) * np.clip((r - rs * c) / max(r - rt, 1e-9), 0, 1)
        rl = 0.22 * r
        zl = -g - p * (1 - rl * c / r)
        a = lambda k: np.pi / 4 * k
        ring = lambda rad, z, t: np.stack([rad * np.cos(t), rad * np.sin(t), np.full(len(t), z)], 1)
        k8 = np.arange(8)
        n = 16 * arc
        t = np.arange(n) * 2 * np.pi / n
        v = np.vstack([ring(rt, zt, a(k8)), ring(rs, zs, a(k8 + 0.5)), ring(r, g, t), ring(r, -g, t), ring(rl, zl, a(k8 + 0.5)),
                       [[0, 0, -g - p], [0, 0, zt]]])
        T, S, G, H, L, C, O = 0, 8, 16, 16 + n, 16 + 2 * n, 24 + 2 * n, 25 + 2 * n
        f = []
        for k in range(8):
            m, q = (k + 1) % 8, (k - 1) % 8
            at = lambda j: (2 * arc * k + j) % n
            f += [(O, T + k, T + m), (T + k, S + k, T + m), (T + k, S + q, G + at(0)), (T + k, G + at(0), S + k)]
            f += [(C, L + k, H + at(0)), (C, H + at(0), L + q)]
            for j in range(arc):
                f += [(S + k, G + at(j), G + at(j + 1)), (S + k, G + at(arc + j), G + at(arc + j + 1)),
                      (L + k, H + at(j + 1), H + at(j)), (L + k, H + at(arc + j + 1), H + at(arc + j))]
        for j in range(n):
            m = (j + 1) % n
            f += [(G + j, H + j, H + m), (G + j, H + m, G + m)]
        return v, np.array(f)


@dataclass
class Seat:
    """
    The cut for one stone. Below the girdle it is a ring of metal shaped like the pavilion that
    the stone rests on (bearing), and under that a wider room so that the point never touches.
    """
    style: str = "flush"            # flush | pave | bead | prong: chooses defaults in the interface, the cut is described below
    rise: float = 0.0               # table above the metal; 0 = flush, negative = sunk
    extra: float = 0.05             # seat diameter minus stone diameter
    allowance: float = 0.0          # taken off all around, for casting and finishing
    bearing: float = 0.15           # width of the ring the stone rests on
    clearance: float = 0.05         # room under the pavilion
    under: float = 0.05             # extra depth below the point of the stone
    hole: float = 0.0               # diameter of an opening through to the back, 0 = closed
    metal: float = 0.1              # smallest metal between two seats
    floor: float = 0.3              # smallest metal between a seat and the inside

    def check(self):
        return _within(self, dict(rise=(-2, 3), extra=(0, 1), allowance=(0, 0.5), bearing=(0.02, 2), clearance=(0, 0.5),
                                  under=(0, 2), hole=(0, 5), metal=(0, 5), floor=(0, 5)))

    def girdle_depth(self, d, gem):
        """How far the middle of the girdle lies below the metal surface."""
        return d * (gem.crown + gem.girdle / 2) - self.rise

    def radius(self, d):
        return (d + self.extra) / 2 + self.allowance

    def profile(self, d, gem, top):
        """Outline (r, z) of the closed cut from the bottom to `top`, both relative to the girdle."""
        r, big = d / 2, self.radius(d)
        slope = gem.pavilion / 0.5
        z0 = -gem.girdle * d / 2 - self.allowance * np.hypot(1, slope)       # cone through the lower girdle edge
        cone = lambda x: z0 + (x - r) * slope
        inner = max(0.12 * r, r - self.bearing)
        drop = self.clearance * np.hypot(1, slope)
        tip = cone(0) - max(drop, self.under)
        pts = [(0.0, tip)]
        if drop > 0:
            # the room under the bearing runs alongside the pavilion
            pts += [(inner, cone(inner) - drop)] if tip < cone(inner) - drop else []
        pts += [(inner, cone(inner)), (big, cone(big))]
        # stones that stand above the metal need no cut higher than the surface
        return np.array(pts + [(big, max(top, cone(big) + 0.05))])

    def cutter(self, d, gem, depth, over=1.5, back=0.0, segments=48):
        """Solid cut. depth: girdle below the surface; over: how far it reaches out of the metal; back: length of the hole."""
        p = self.profile(d, gem, depth + over)
        s = _revolve(np.vstack([p, [0, p[-1, 1]]]), segments)
        if self.hole > 0 and back > 0:
            s = s + m3.Manifold.cylinder(back, self.hole / 2, self.hole / 2, 32).translate([0, 0, p[0, 1] - back + 0.02])
        return s


@dataclass
class ProngShape:
    shape: str = "round"            # round (domed post) | taper
    taper: float = 0.6              # top diameter / bottom diameter
    root: float = 0.3               # depth inside the metal

    def check(self):
        return _within(self, dict(taper=(0.2, 1), root=(0.05, 2)))

    def outline(self, d, h, steps=8):
        """(r, z) from the root to the top; z = 0 is the metal surface."""
        r = d / 2
        top = r * (self.taper if self.shape == "taper" else 1)
        cap = min(top, h) if h > 0 else 0
        t = np.linspace(0, np.pi / 2, steps + 1)
        dome = np.stack([top * np.cos(t), h - cap + cap * np.sin(t)], 1)
        dome[-1, 0] = 0
        return np.vstack([[0, -self.root], [r, -self.root], [r, 0], dome[dome[:, 1] > 1e-6]])

    def solid(self, d, h, segments=24):
        return _revolve(self.outline(d, h), segments)


def _revolve(outline, segments):
    return m3.Manifold.revolve(m3.CrossSection([np.asarray(outline, float)]), segments)


def frame(p, n):
    """3x4 matrix that moves a local solid to point p with +Z along n."""
    n = np.asarray(n, float) / np.linalg.norm(n)
    x = np.cross([0, 1, 0] if abs(n[1]) < 0.9 else [1, 0, 0], n)
    x /= np.linalg.norm(x)
    return np.stack([x, np.cross(n, x), n, np.asarray(p, float)], 1)


def outside_distance(outline, q):
    """
    Distance in the (r, z) plane from points q to a solid of revolution, negative inside.
    outline runs from the axis, along the outside, up to its top end.
    """
    a = np.vstack([outline, [0, outline[-1, 1]]])
    p, s = a[:-1], a[1:] - a[:-1]
    keep = (s ** 2).sum(1) > 1e-18
    p, s = p[keep], s[keep]
    w = q[:, None] - p[None]
    t = np.clip((w * s).sum(-1) / (s ** 2).sum(1), 0, 1)
    d = np.linalg.norm(w - t[..., None] * s, axis=-1).min(axis=1)
    y, y1, y2 = q[:, 1:2], p[:, 1], (p + s)[:, 1]
    with np.errstate(divide="ignore", invalid="ignore"):
        x = p[:, 0] + (y - y1) / (y2 - y1) * s[:, 0]
    inside = (((y1 <= y) != (y2 <= y)) & (x > q[:, :1])).sum(axis=1) % 2 == 1
    return np.where(inside, -d, d)

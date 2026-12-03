"""
Round brilliant cut stone, built in a local frame:
origin = girdle centre, +Z = towards the table.

Proportions are the standard "ideal" round brilliant (Tolkowsky-ish):
table 57% of diameter, crown height 16.2%, pavilion depth 43.1%,
girdle ~3%. These are fixed in v1; fancy cuts come later.
"""
from dataclasses import dataclass

import numpy as np
import trimesh

from engine.manifold_ops import to_manifold


@dataclass(frozen=True)
class RoundBrilliant:
    diameter: float = 1.0
    table_ratio: float = 0.57
    crown_ratio: float = 0.162
    pavilion_ratio: float = 0.431
    girdle_ratio: float = 0.03

    @property
    def radius(self):
        return self.diameter / 2.0

    @property
    def girdle_half(self):
        return self.diameter * self.girdle_ratio / 2.0

    @property
    def crown_height(self):
        return self.diameter * self.crown_ratio

    @property
    def pavilion_depth(self):
        return self.diameter * self.pavilion_ratio

    @property
    def table_z(self):
        """Height of the table above the girdle centre."""
        return self.girdle_half + self.crown_height

    @property
    def culet_z(self):
        """Depth of the culet below the girdle centre (negative)."""
        return -(self.girdle_half + self.pavilion_depth)

    @property
    def approx_carat(self):
        # Common trade approximation for rounds: ct ~= d^2 * total depth * 0.0061
        total_depth = self.table_z - self.culet_z
        return self.diameter ** 2 * total_depth * 0.0061

    def mesh(self) -> trimesh.Trimesh:
        r = self.radius
        rings = []

        def ring(radius, z, n, phase=0.0):
            a = np.linspace(0, 2 * np.pi, n, endpoint=False) + phase
            return np.column_stack([radius * np.cos(a), radius * np.sin(a), np.full(n, z)])

        rings.append(ring(r * self.table_ratio, self.table_z, 8, np.pi / 8))
        rings.append(ring(r * 0.80, self.girdle_half + self.crown_height * 0.55, 8))
        rings.append(ring(r, self.girdle_half, 16))
        rings.append(ring(r, -self.girdle_half, 16))
        rings.append(ring(r * 0.55, self.culet_z * 0.55, 8, np.pi / 8))
        rings.append(np.array([[0.0, 0.0, self.culet_z]]))

        return trimesh.convex.convex_hull(np.vstack(rings))


def stone_mesh_at(stone: RoundBrilliant, girdle_center, normal) -> trimesh.Trimesh:
    m = stone.mesh()
    T = trimesh.geometry.align_vectors([0.0, 0.0, 1.0], normal)
    T[:3, 3] = girdle_center
    m.apply_transform(T)
    return m


def seat_cutter(
    stone: RoundBrilliant,
    clearance=0.02,
    bore_above=0.6,
    hole_ratio=0.5,
    hole_depth=3.0,
    sections=48,
):
    """
    Seat cutter in the stone's local frame (girdle centre at origin).

    - bore: straight cylinder at girdle diameter + clearance, from the girdle
      up and out through the top surface (stone drops in from the front)
    - pavilion cone: matches the stone's pavilion angle so the stone sits on it
    - cleaning hole: smaller through-hole behind the culet (light + cleaning)
    Returns a list of manifold solids (convex pieces) to union.
    """
    import manifold3d

    rs = stone.radius + clearance
    gh = stone.girdle_half
    # bore + pavilion cone as one convex hull
    a = np.linspace(0, 2 * np.pi, sections, endpoint=False)
    circle = np.column_stack([rs * np.cos(a), rs * np.sin(a)])
    pts = np.vstack([
        np.column_stack([circle, np.full(sections, gh + bore_above)]),
        np.column_stack([circle, np.full(sections, -gh)]),
        [[0.0, 0.0, stone.culet_z - clearance]],
    ])
    body = manifold3d.Manifold.hull_points(pts)

    hole_r = stone.radius * hole_ratio
    hole = manifold3d.Manifold.cylinder(hole_depth, hole_r, hole_r, sections).translate(
        [0.0, 0.0, -hole_depth + 0.01]
    )
    return [body, hole]


def stone_manifold(stone: RoundBrilliant):
    return to_manifold(stone.mesh())

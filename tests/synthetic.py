"""Synthetic test teeth: a row of rounded front teeth on a gentle arch (mm)."""
import numpy as np
import trimesh

from engine.manifold_ops import to_manifold, to_trimesh, union_all


def make_test_teeth(count=4, width=7.5, radius=40.0):
    parts = []
    span = (count - 1) * width
    for i in range(count):
        x = i * width - span / 2
        angle = x / radius
        t = trimesh.creation.icosphere(subdivisions=4, radius=1.0)
        t.apply_scale([4.0, 2.6, 5.5])  # half-width, half-depth, half-height
        # flatten the back so the front (+Y) is the larger visible face
        t.apply_transform(trimesh.transformations.rotation_matrix(-angle, [0, 0, 1]))
        t.apply_translation([radius * np.sin(angle), radius * np.cos(angle) - radius, 0.0])
        parts.append(to_manifold(t))
    return to_trimesh(union_all(parts))

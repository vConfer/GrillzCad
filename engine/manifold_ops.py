"""Thin helpers between trimesh and manifold3d (robust mesh booleans)."""
import numpy as np
import trimesh
import manifold3d


def to_manifold(mesh: trimesh.Trimesh) -> manifold3d.Manifold:
    m = manifold3d.Manifold(
        manifold3d.Mesh(
            vert_properties=np.asarray(mesh.vertices, dtype=np.float32),
            tri_verts=np.asarray(mesh.faces, dtype=np.uint32),
        )
    )
    if m.status() != manifold3d.Error.NoError:
        raise ValueError(f"Mesh is not a valid closed solid: {m.status()}")
    return m


def to_trimesh(m: manifold3d.Manifold) -> trimesh.Trimesh:
    out = m.to_mesh()
    return trimesh.Trimesh(
        vertices=np.asarray(out.vert_properties[:, :3], dtype=np.float64),
        faces=np.asarray(out.tri_verts, dtype=np.int64),
        process=False,
    )


def union_all(parts):
    parts = [p for p in parts if p is not None and not p.is_empty()]
    if not parts:
        return manifold3d.Manifold()
    if len(parts) == 1:
        return parts[0]
    return manifold3d.Manifold.batch_boolean(parts, manifold3d.OpType.Add)


def frame_matrix(origin, normal):
    """4x3 affine (manifold layout) mapping local +Z to `normal`, origin to `origin`."""
    T = trimesh.geometry.align_vectors([0.0, 0.0, 1.0], normal)
    T[:3, 3] = origin
    return T[:3, :4]


def place(m: manifold3d.Manifold, origin, normal) -> manifold3d.Manifold:
    return m.transform(frame_matrix(origin, normal))

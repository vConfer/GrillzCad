"""Exact solid modelling through Manifold: booleans, splits, primitives."""
import manifold3d as m3
import numpy as np

from backend.geometry import topology as topo


class NotSolid(ValueError):
    """The mesh is not a closed solid, so booleans are undefined. `report` says why."""

    def __init__(self, message, report):
        super().__init__(message)
        self.report = report


def apply_matrix(matrix, v):
    v = np.asarray(v, np.float64)
    return v @ matrix[:3, :3].T + matrix[:3, 3]


def describe_problems(r):
    parts = []
    if r["holes"] or r["boundary_edges"]:
        parts.append(f"{max(r['holes'], 1):,} hole{'s' if r['holes'] != 1 else ''}")
    if r["nonmanifold_edges"]:
        parts.append(f"{r['nonmanifold_edges']:,} non-manifold edges")
    if r["flipped_edges"]:
        parts.append(f"{r['flipped_edges']:,} edges where the normals disagree")
    if r["inside_out"]:
        parts.append("its normals point inwards")
    return " and ".join(parts) or "an invalid surface"


def to_solid(v, f, name="Object") -> m3.Manifold:
    try:
        m = m3.Manifold(m3.Mesh64(vert_properties=np.ascontiguousarray(v, np.float64),
                                  tri_verts=np.ascontiguousarray(f, np.uint64)))
        bad = m.status() != m3.Error.NoError   # manifold3d 3.x reports, 4.x raises
    except Exception as e:
        if type(e).__name__ != "ManifoldError":
            raise
        m, bad = m3.Manifold(), True
    if bad or m.is_empty() or m.volume() < 0:
        r = topo.analyze(v, f)
        if m.is_empty() and not bad and r["watertight"] and not r["inside_out"]:
            raise NotSolid(f"'{name}' has no volume.", r)
        what = describe_problems(r)
        raise NotSolid(f"'{name}' is not a closed solid: it has {what}." if not r["inside_out"] else
                       f"'{name}' is inside out: {what}.", r)
    return m


def from_solid(m: m3.Manifold):
    out = m.to_mesh()
    return (np.array(out.vert_properties[:, :3], np.float32), np.array(out.tri_verts, np.int64))


def boolean(solids, op):
    kinds = {"union": m3.OpType.Add, "subtract": m3.OpType.Subtract, "intersect": m3.OpType.Intersect}
    return m3.Manifold.batch_boolean(solids, kinds[op])


def primitive(kind, p):
    """Primitives centred on the origin with +Y up. All sizes in mm."""
    seg = int(np.clip(p.get("segments", 64), 3, 512))
    size = lambda key, default: max(1e-3, float(p.get(key, default)))
    if kind == "cube":
        m = m3.Manifold.cube([size("width", 10), size("height", 10), size("depth", 10)], True)
        n = int(np.clip(p.get("divisions", 1), 1, 128))
        return m.refine(n) if n > 1 else m
    if kind == "sphere":
        return m3.Manifold.sphere(size("diameter", 10) / 2, max(4, seg))
    up = [-90.0, 0.0, 0.0]
    if kind == "cylinder":
        r = size("diameter", 10) / 2
        return m3.Manifold.cylinder(size("height", 10), r, r, seg, True).rotate(up)
    if kind == "cone":
        return m3.Manifold.cylinder(size("height", 10), size("diameter", 10) / 2,
                                    max(0.0, float(p.get("top_diameter", 0))) / 2, seg, True).rotate(up)
    raise ValueError(f"Unknown shape '{kind}'")

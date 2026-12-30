"""Boolean and cutting operations on closed solids."""
import numpy as np

from backend.geometry import solid, topology
from backend.ops import GeometryError, mesh_arrays, objects, op


def _solids(ctx, meta, arrays):
    """All objects as solids in the coordinates of the first one, so its placement is kept."""
    objs = objects(meta, arrays)
    inv = np.linalg.inv(objs[0][1])
    out = []
    for i, (name, m, v, f) in enumerate(objs):
        ctx.progress(0.1 + 0.3 * i / len(objs), "Checking the objects")
        try:
            out.append(solid.to_solid(v if i == 0 else solid.apply_matrix(inv @ m, v), f, name))
        except solid.NotSolid as e:
            raise GeometryError(f"{e} Booleans need closed solids. Repair it, or use voxel remesh if the "
                                "repair is not enough.", "repair", i) from None
    return objs, out


def _pack(solids, volume_before=None):
    meshes = [solid.from_solid(s) for s in solids]
    return {"reports": [topology.analyze(v, f) for v, f in meshes], "volume_before": volume_before}, mesh_arrays(meshes)


@op("boolean")
def boolean(ctx, meta, arrays):
    kind = meta.get("params", {}).get("kind", "union")
    if kind not in ("union", "subtract", "intersect", "split"):
        raise GeometryError(f"Unknown boolean '{kind}'")
    objs, solids = _solids(ctx, meta, arrays)
    if len(solids) < 2:
        raise GeometryError("Select two or more objects.")
    ctx.progress(0.5, "Computing the result")
    before = solids[0].volume()
    if kind == "split":
        cutter = solids[1] if len(solids) == 2 else solid.boolean(solids[1:], "union")
        inside, outside = solids[0].split(cutter)
        if inside.is_empty() or outside.is_empty():
            raise GeometryError(f"The cutter does not divide '{objs[0][0]}' into two parts.")
        return _pack([outside, inside], before)
    r = solid.boolean(solids, kind)
    if r.is_empty():
        raise GeometryError("The result is empty: " + (
            "the objects do not overlap." if kind == "intersect" else "the cutter removes the whole object."))
    if kind == "subtract" and abs(r.volume() - before) < 1e-9 * max(before, 1):
        raise GeometryError(f"The cutter does not touch '{objs[0][0]}', so nothing would change.")
    return _pack([r], before)


@op("slice")
def slice_plane(ctx, meta, arrays):
    """Cut with a world plane (normal, offset in mm). keep: above | below | both. Cuts are capped."""
    p = meta.get("params", {})
    objs, (s, *_) = _solids(ctx, meta, arrays)
    n, m = np.asarray(p["normal"], float), objs[0][1]
    local_n = m[:3, :3].T @ n
    local_d = float(p["offset"]) - n @ m[:3, 3]
    scale = np.linalg.norm(local_n)
    ctx.progress(0.5, "Cutting")
    above, below = s.split_by_plane(local_n / scale, local_d / scale)
    if above.is_empty() or below.is_empty():
        raise GeometryError(f"The plane does not pass through '{objs[0][0]}'.")
    keep = {"above": [above], "below": [below], "both": [above, below]}[p.get("keep", "both")]
    return _pack(keep, s.volume())


@op("separate")
def separate(ctx, meta, arrays):
    """Split an object into its disconnected pieces, largest first. Works on open meshes too."""
    from backend.geometry.repair import compact
    name, _, v, f = objects(meta, arrays)[0]
    part = topology.face_components(f)
    size = np.bincount(part)
    if len(size) < 2:
        raise GeometryError(f"'{name}' is a single piece.")
    if len(size) > 200:
        raise GeometryError(f"'{name}' has {len(size):,} loose pieces. Remove the small ones with Repair first.")
    meshes = [compact(v, f[part == i]) for i in np.argsort(-size)]
    return {"reports": [topology.analyze(a, b) for a, b in meshes]}, mesh_arrays(meshes)


@op("merge")
def merge(ctx, meta, arrays):
    """Put objects into one object without changing any surface (not a boolean)."""
    objs = objects(meta, arrays)
    if len(objs) < 2:
        raise GeometryError("Select two or more objects.")
    inv = np.linalg.inv(objs[0][1])
    vs = [objs[0][2]] + [solid.apply_matrix(inv @ m, v).astype(np.float32) for _, m, v, _ in objs[1:]]
    offs = np.cumsum([0] + [len(x) for x in vs[:-1]])
    v, f = np.concatenate(vs), np.concatenate([o[3] + k for o, k in zip(objs, offs)])
    return {"reports": [topology.analyze(v, f)]}, mesh_arrays([(v, f)])

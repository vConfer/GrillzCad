"""Repair, remeshing, and resolution tools. Results stay in the object's own coordinates."""
import numpy as np

from backend.geometry import refine, repair as rep, sdf, topology
from backend.ops import GeometryError, mesh_arrays, objects, op


def _result(v, f, log=(), extra=None):
    if not len(f):
        raise GeometryError("Nothing is left after this operation, so it was not applied.")
    return {"report": topology.analyze(v, f), "log": list(log), **(extra or {})}, mesh_arrays([(v, f)])


@op("analyze")
def analyze(ctx, meta, arrays):
    return {"parts": [topology.analyze(v, f) for _, _, v, f in objects(meta, arrays)]}, {}


@op("repair")
def repair(ctx, meta, arrays):
    _, _, v, f = objects(meta, arrays)[0]
    ctx.progress(0.1, "Repairing the mesh")
    p = meta.get("params", {})
    limit = p.get("max_hole_mm")
    v, f, log = rep.repair(v, f, float(p.get("weld_mm", 0)), float(p.get("min_part_percent", 0)) / 100,
                           bool(p.get("fill_holes", True)), None if limit is None else float(limit),
                           bool(p.get("fix_normals", True)))
    return _result(v, f, log)


@op("voxel_remesh")
def voxel_remesh(ctx, meta, arrays):
    name, _, v, f = objects(meta, arrays)[0]
    pitch = float(meta.get("params", {}).get("voxel_mm", 0.2))
    if not 0.01 <= pitch <= 10:
        raise GeometryError("The voxel size must be between 0.01 and 10 mm.")
    v, f, log = rep.repair(v, f)
    if topology.build_edges(f).boundary.size:
        raise GeometryError(f"The holes in '{name}' could not be closed, so it has no inside to remesh.")
    try:
        v, f = sdf.voxel_remesh(v, f, pitch, ctx.progress)
    except sdf.GridTooLarge as e:
        raise GeometryError(str(e)) from None
    if not len(f):
        raise GeometryError(f"'{name}' is thinner than the {pitch:g} mm voxel size everywhere. Use a smaller size.")
    # Sheets thinner than a voxel leave specks behind; they are not printable features.
    part = topology.face_components(f)
    vol = np.abs(np.bincount(part, topology.signed_volumes(v, f)))
    keep = vol >= min(8 * pitch ** 3, vol.max())
    if not keep.all():
        log.append(f"Removed {int((~keep).sum()):,} specks smaller than the voxel size")
        f = f[keep[part]]
    return _result(*rep.compact(v, f), log)


@op("subdivide")
def subdivide(ctx, meta, arrays):
    name, _, v, f = objects(meta, arrays)[0]
    if len(f) * 4 > 8_000_000:
        raise GeometryError(f"Subdividing would create {len(f) * 4 / 1e6:.1f} million triangles. "
                            "Refine a masked area instead, or reduce the object first.")
    if meta.get("params", {}).get("smooth", True):
        try:
            v, f = refine.loop_subdivide(v, f)
        except ValueError:
            raise GeometryError(f"'{name}' has non-manifold edges, so it cannot be smoothed.", "repair", 0) from None
        mask = None
    else:
        v, f, _ = refine.refine_faces(v, f, np.ones(len(f), bool))
    return _result(v, f)


@op("refine_masked")
def refine_masked(ctx, meta, arrays):
    """Split only the triangles under the painted mask until their edges are short enough."""
    _, _, v, f = objects(meta, arrays)[0]
    mask = arrays["mask0"]
    if len(mask) != len(v):
        raise GeometryError("The mask does not match the object.")
    target = float(meta.get("params", {}).get("edge_mm", 0.15))
    if target < 0.01:
        raise GeometryError("The target edge length must be at least 0.01 mm.")
    if not (mask > 0.5).any():
        raise GeometryError("Paint a mask over the area to refine first.")
    before = len(f)
    for step in range(8):
        t = v[f]
        long = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > target
        sel = (mask[f] > 0.5).any(axis=1) & long
        if not sel.any():
            break
        if len(f) + 3 * int(sel.sum()) > 8_000_000:
            raise GeometryError("This would create more than 8 million triangles. Use a longer edge length.")
        v, f, mask = refine.refine_faces(v, f, sel, mask)
        ctx.progress((step + 1) / 8, "Refining")
    if len(f) == before:
        raise GeometryError(f"The masked area is already finer than {target:g} mm.")
    m, a = _result(v, f)
    a["mask0"] = mask.astype(np.float32)
    return m, a


@op("decimate")
def decimate(ctx, meta, arrays):
    _, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    target = max(4, int(p.get("target_triangles", len(f) // 2)))
    if target >= len(f):
        raise GeometryError(f"The object already has only {len(f):,} triangles.")
    ctx.progress(0.1, "Reducing triangles")
    was_closed = topology.build_edges(f)
    was_closed = bool((was_closed.count == 2).all())
    v2, f2 = refine.decimate(v, f, target)
    log = []
    if was_closed and not topology.analyze(v2, f2)["watertight"]:
        v2, f2, log = rep.repair(v2, f2)
    return _result(v2, f2, log)

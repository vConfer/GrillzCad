"""Import and export."""
import numpy as np

from backend.geometry import meshio, orient, ownshell, repair, topology
from backend.geometry.intersections import self_intersections, settle
from backend.geometry.solid import apply_matrix
from backend.ops import GeometryError, mesh_arrays, objects, op


@op("import")
def import_file(ctx, meta, arrays):
    """meta: ext. arrays: file (bytes). Returns the meshes in file units with a report for each."""
    ctx.progress(0.05, "Reading the file")
    try:
        parts = meshio.read(arrays["file"].tobytes(), meta["ext"])
    except ValueError as e:
        raise GeometryError(str(e)) from None
    meshes, reports = [], []
    for i, (name, v, f) in enumerate(parts):
        ctx.progress(0.3 + 0.6 * i / len(parts), "Joining triangles and checking the mesh")
        raw = len(v)
        # STL stores three separate corners per triangle; joining identical ones is lossless.
        v, f = repair.weld(v, f)
        if not len(f):
            continue
        r = topology.analyze(v, f)
        r["name"], r["merged_vertices"] = name, raw - len(v)
        meshes.append((v, f))
        reports.append(r)
    if not meshes:
        raise GeometryError("Every triangle in the file has zero size.")
    return {"parts": reports}, mesh_arrays(meshes)


@op("auto_orient")
def auto_orient(ctx, meta, arrays):
    """Rotation about the object's centre that lays an arch flat, as a column-major 4x4 world delta."""
    _, m, v, f = objects(meta, arrays)[0]
    p = apply_matrix(m, v)
    r = orient.auto_orient(p, f)
    if topology.analyze(p, f)["watertight"]:                       # a shell shows which side the teeth go in
        turn, room = ownshell.way_up(p, f)
        r = turn if room > 15 else r
    c = (p.min(axis=0) + p.max(axis=0)) / 2
    t = np.eye(4)
    t[:3, :3] = r
    t[:3, 3] = c - r @ c
    return {"matrix": t.T.ravel().tolist()}, {}


def validate_part(name, v, f, ctx, at, share, mend=False):
    """Report on one object. mend: undo crossings of a few thousandths of a millimetre and return (report, vertices)."""
    r = topology.analyze(v, f, deep=True)
    hits = self_intersections(v, f, lambda x: ctx.progress(at + share * x, f"Checking '{name}' for crossings"))
    if mend and 0 < len(hits) < 2000:
        w, left = settle(v, f)
        if left < len(hits):
            v, hits = w, self_intersections(w, f)
    r.update(name=name, self_intersecting_faces=int(len(hits)))
    problems = []
    if not r["watertight"] and (r["holes"] or r["boundary_edges"]):
        problems.append(f"Not watertight: {r['holes']:,} hole(s)")
    if r["nonmanifold_edges"]:
        problems.append(f"{r['nonmanifold_edges']:,} non-manifold edges")
    if r["flipped_edges"]:
        problems.append(f"Normals disagree on {r['flipped_edges']:,} edges")
    if r["inside_out"]:
        problems.append("Normals point inwards")
    if len(hits):
        problems.append(f"{len(hits):,}{'+' if len(hits) >= 20_000 else ''} triangles cross each other")
    warnings = []
    if r["nonmanifold_vertices"]:
        warnings.append(f"{r['nonmanifold_vertices']:,} places where the surface touches itself at one point")
    if r["degenerate_faces"]:
        warnings.append(f"{r['degenerate_faces']:,} triangles with practically no area")
    if r["components"] > 1:
        warnings.append(f"Made of {r['components']:,} separate pieces")
    r["problems"], r["warnings"] = problems, warnings
    return (r, v) if mend else r


@op("validate")
def validate(ctx, meta, arrays):
    objs = objects(meta, arrays)
    share = 0.9 / len(objs)
    return {"parts": [validate_part(n, apply_matrix(m, v).astype(np.float32), f, ctx, i * share, share)
                      for i, (n, m, v, f) in enumerate(objs)]}, {}


@op("export")
def export(ctx, meta, arrays):
    """Check every object and write one file in world millimetres."""
    fmt = meta.get("format", "stl")
    objs = [(n, apply_matrix(m, v).astype(np.float32), f) for n, m, v, f in objects(meta, arrays)]
    share = 0.85 / len(objs)
    checked = [validate_part(n, v, f, ctx, i * share, share, mend=True) for i, (n, v, f) in enumerate(objs)]
    reports, objs = [r for r, _ in checked], [(n, w, f) for (n, _, f), (_, w) in zip(objs, checked)]
    ctx.progress(0.9, "Writing the file")
    try:
        data = meshio.write(objs, fmt)
    except ValueError as e:
        raise GeometryError(str(e)) from None
    lo = np.min([v.min(axis=0) for _, v, _ in objs], axis=0)
    hi = np.max([v.max(axis=0) for _, v, _ in objs], axis=0)
    return ({"parts": reports, "ok": not any(r["problems"] for r in reports),
             "size": (hi - lo).astype(float).tolist()}, {"file": np.frombuffer(data, np.uint8)})

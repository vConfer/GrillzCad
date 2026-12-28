"""Offset, hollow, solidify, edge finishing and cuts with a drawn outline."""
import manifold3d as m3
import numpy as np

from backend.geometry import offsets, repair, sdf, solid, topology
from backend.ops import GeometryError, mesh_arrays, objects, op


def _one(meta, arrays, closed=True):
    name, m, v, f = objects(meta, arrays)[0]
    if closed:
        try:
            solid.to_solid(v, f, name)
        except solid.NotSolid as e:
            raise GeometryError(str(e), "repair", 0) from None
    return name, m, v, f


def _number(p, key, default, lo, hi, what):
    x = float(p.get(key, default))
    if not lo <= x <= hi:
        raise GeometryError(f"{what} must be between {lo:g} and {hi:g} mm.")
    return x


def _done(v, f, log=()):
    if not len(f):
        raise GeometryError("Nothing is left with these sizes.")
    return {"report": topology.analyze(v, f), "log": list(log)}, mesh_arrays([(v, f)])


def _grid(work):
    try:
        return work()
    except sdf.GridTooLarge as e:
        raise GeometryError(str(e)) from None


@op("offset")
def offset(ctx, meta, arrays):
    _, _, v, f = _one(meta, arrays)
    p = meta.get("params", {})
    d = _number(p, "distance", 0.5, -20, 20, "The distance")
    if abs(d) < 0.01:
        raise GeometryError("The distance must be at least 0.01 mm.")
    return _done(*_grid(lambda: offsets.offset(v, f, d, _number(p, "detail", 0.15, 0.03, 2, "The detail"), ctx.progress)))


@op("hollow")
def hollow(ctx, meta, arrays):
    """Leave a wall of even thickness. The outer surface is not touched."""
    name, _, v, f = _one(meta, arrays)
    p = meta.get("params", {})
    wall = _number(p, "wall", 1, 0.1, 20, "The wall")
    iv, if_ = _grid(lambda: offsets.offset(v, f, -wall, _number(p, "detail", 0.15, 0.03, 2, "The detail"), ctx.progress))
    if not len(if_):
        raise GeometryError(f"'{name}' is thinner than two {wall:g} mm walls everywhere, so there is nothing to hollow.")
    ctx.progress(0.9, "Cutting the cavity")
    r = solid.to_solid(v, f) - solid.to_solid(iv, if_)
    return _done(*solid.from_solid(r), ["The cavity is closed. Cut an opening with a boolean or a drawn cut if you need one"])


@op("solidify")
def solidify(ctx, meta, arrays):
    name, _, v, f = _one(meta, arrays, closed=False)
    if not topology.build_edges(f).boundary.size:
        raise GeometryError(f"'{name}' is already closed. Use Hollow to give it a wall.")
    p = meta.get("params", {})
    side = p.get("side", "outside")
    if side not in ("outside", "inside", "both"):
        raise GeometryError("Choose outside, inside or both.")
    t = _number(p, "thickness", 1, 0.1, 20, "The thickness")
    detail = min(_number(p, "detail", 0.15, 0.03, 2, "The detail"), t / 3)
    return _done(*_grid(lambda: offsets.solidify(v, f, t, side, detail, ctx.progress)))


@op("edge_finish")
def edge_finish(ctx, meta, arrays):
    """Round, chamfer or bevel the sharp outer edges, everywhere or only under the mask."""
    name, _, v, f = _one(meta, arrays)
    p = meta.get("params", {})
    size = _number(p, "size", 0.3, 0.02, 10, "The size")
    mask = arrays.get("mask0") if p.get("masked") else None
    if p.get("masked") and (mask is None or not (mask > 0.5).any()):
        raise GeometryError("Paint a mask over the edges first, or turn off 'Only under the mask'.")
    if p.get("style", "round") == "round":
        r = _grid(lambda: offsets.round_edges(v, f, size, _number(p, "detail", 0.12, 0.03, 2, "The detail"), mask, ctx.progress))
        if not len(r[1]):
            raise GeometryError(f"A {size:g} mm radius does not fit anywhere inside '{name}'. Use a smaller one.")
        return _done(*r)
    second = _number(p, "second", size, 0.02, 10, "The second size") if p["style"] == "bevel" else size
    ctx.progress(0.3, "Finding sharp edges")
    try:
        r, count = offsets.chamfer(solid.to_solid(v, f), v, f, size, second, float(np.clip(p.get("angle", 30), 5, 170)), mask)
    except ValueError:
        raise GeometryError("This object has too many sharp edges for a chamfer. Raise the angle, use a mask, "
                            "or round the edges instead.") from None
    if not count:
        raise GeometryError("No sharp edges were found. Lower the angle, or use a rounded edge.")
    return _done(*solid.from_solid(r), [f"{count:,} edge pieces finished"])


@op("cut_drawn")
def cut_drawn(ctx, meta, arrays):
    """
    Cut with an outline drawn on the screen, straight through along the view.
    params.near and params.far hold origin, x and y vectors (world) of two planes across the view.
    """
    p = meta.get("params", {})
    name, m, v, f = objects(meta, arrays)[0]
    outline = np.asarray(arrays.get("outline", ()), np.float64).reshape(-1, 2)
    if len(outline) < 3:
        raise GeometryError("Draw an outline first.")
    planes = [np.asarray(p[k], float).reshape(3, 3) for k in ("near", "far")]
    # both directions, so that a crossing outline keeps all of its loops
    section = m3.CrossSection([outline]) + m3.CrossSection([outline[::-1]])
    section = section.simplify(1e-4)
    if section.is_empty():
        raise GeometryError("The outline has no area.")
    keep = p.get("keep", "outside")
    inv = np.linalg.inv(m)
    if topology.build_edges(f).boundary.size:                       # open surface: drop whole triangles
        w = solid.apply_matrix(m, v)
        inside = _inside_outline(w, planes, section.to_polygons())
        t = inside[f].sum(axis=1) >= 2
        if keep == "both":
            groups = [~t, t]
        else:
            groups = [t if keep == "inside" else ~t]
        if any(not g.any() for g in groups) or t.all():
            raise GeometryError(f"The outline does not divide '{name}'.")
        meshes = [repair.compact(v, f[g]) for g in groups]
        return {"reports": [topology.analyze(*x) for x in meshes]}, mesh_arrays(meshes)
    polys = section.to_polygons()
    tri = np.asarray(m3.triangulate(polys))
    pts = np.concatenate(polys)
    n = len(pts)
    at = [pl[0] + pts[:, :1] * pl[1] + pts[:, 1:] * pl[2] for pl in planes]
    sides, start = [], 0
    for q in polys:
        i = np.arange(len(q)) + start
        j = np.roll(i, -1)
        sides += [np.stack([i, j, j + n], 1), np.stack([i, j + n, i + n], 1)]
        start += len(q)
    cv, cf = np.concatenate(at), np.concatenate([tri[:, ::-1], tri + n] + sides)
    if topology.volume(cv, cf) < 0:
        cf = cf[:, ::-1]
    cutter = solid.to_solid(solid.apply_matrix(inv, cv), cf, "The outline")
    try:
        base = solid.to_solid(v, f, name)
    except solid.NotSolid as e:
        raise GeometryError(str(e), "repair", 0) from None
    ctx.progress(0.5, "Cutting")
    inside, outside = base.split(cutter)
    if inside.is_empty() or outside.is_empty():
        raise GeometryError(f"The outline does not divide '{name}'.")
    meshes = [solid.from_solid(x) for x in {"outside": [outside], "inside": [inside], "both": [outside, inside]}[keep]]
    return {"reports": [topology.analyze(*x) for x in meshes]}, mesh_arrays(meshes)


def _inside_outline(w, planes, polys):
    """Project world points through the view and test them against the polygons (even-odd)."""
    (o0, x0, y0), (o1, x1, y1) = planes
    depth = np.cross(x0, y0)
    depth /= np.linalg.norm(depth)
    t = ((w - o0) @ depth) / ((o1 - o0) @ depth)
    # at depth t the plane is a blend of both, because the edges of the view are straight lines
    o, x, y = o0 + t[:, None] * (o1 - o0), x0 + t[:, None] * (x1 - x0), y0 + t[:, None] * (y1 - y0)
    a = np.einsum("ij,ij->i", w - o, x) / np.einsum("ij,ij->i", x, x)
    b = np.einsum("ij,ij->i", w - o, y) / np.einsum("ij,ij->i", y, y)
    inside = np.zeros(len(w), bool)
    for q in polys:
        for (ax, ay), (bx, by) in zip(q, np.roll(q, -1, axis=0)):
            if ay == by:
                continue
            m = (ay > b) != (by > b)
            inside ^= m & (a < (bx - ax) * (b - ay) / (by - ay) + ax)
    return inside

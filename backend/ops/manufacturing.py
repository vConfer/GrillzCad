"""Checks before casting, and the enlarged pattern for the printer."""
import numpy as np

from backend.geometry import manufacturing as mf
from backend.geometry import solid, topology
from backend.geometry.fitting import edge_band, vertex_area, wall_thickness
from backend.geometry.intersections import self_intersections, settle
from backend.ops import GeometryError, mesh_arrays, objects, op


def _labels(arrays, v):
    lab = arrays.get("labels0")
    return lab if lab is not None and len(lab) == len(v) and lab.any() else None


def _closed(name, v, f):
    r = topology.analyze(v, f)
    if not r["watertight"] or r["inside_out"]:
        raise GeometryError(f"'{name}' is not a closed solid: it has {solid.describe_problems(r)}. Repair it first.", hint="repair", object_index=0)
    return r


def _part(progress, a, b):
    return lambda x, m="": progress(a + (b - a) * x, m)


def _number(p, key, default, lo, hi):
    x = float(p.get(key, default))
    if not np.isfinite(x) or not lo <= x <= hi:
        raise GeometryError(f"The value for {key.replace('_', ' ')} must be between {lo:g} and {hi:g}.")
    return x


@op("casting_check")
def casting_check(ctx, meta, arrays):
    """Thin walls, thin features, narrow gaps, hollows, crossings and what printing has to support."""
    name, m, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    wall_min, metal, gap = _number(p, "wall", 0.5, 0.05, 5), _number(p, "feature", 0.3, 0, 3), _number(p, "gap", 0.25, 0, 3)
    angle, up = _number(p, "angle", 45, 5, 85), np.asarray(p.get("up", (0, 1, 0)), float)
    if up.shape != (3,) or not np.isfinite(up).all() or np.linalg.norm(up) < 1e-6:
        raise GeometryError("The build direction is not valid.")
    r = _closed(name, v, f)
    w = solid.apply_matrix(m, v)
    labels = _labels(arrays, v)
    ctx.progress(0.03, "Measuring the wall")
    wall = wall_thickness(w, f, labels, progress=_part(ctx.progress, 0.03, 0.35))
    # rounded edges are thin on purpose; only surfaces that belong to a wall count
    walls = np.ones(len(v), bool)
    if labels is not None:
        walls = (edge_band(w, labels) == 0) & (labels != mf.INNER)
    (thin, wide), (narrow, room) = mf.thin_parts(w, f, metal, gap, _part(ctx.progress, 0.35, 0.65))
    codes = np.zeros(len(v), np.uint8)
    limit = np.full(len(v), wall_min)
    seats = arrays.get("seats")                                 # rows: point on the metal, axis, radius; in object coordinates
    if seats is not None and len(seats):
        seats = np.asarray(seats, float).reshape(-1, 7)
        limit[mf.at_seats(v, seats) | mf.behind_seats(v, f, seats, wall)] = _number(p, "seat_floor", 0.3, 0, 5)
        thin &= ~mf.at_seats(v, seats, around=0.3)              # the webs between stones have their own check when they are laid out
    codes[walls & (wall < limit - 0.005)] = mf.WALL
    codes[narrow & (codes == 0)] = mf.GAP
    codes[thin] = mf.FEATURE
    ctx.progress(0.65, "Checking for crossings")
    hits = self_intersections(np.asarray(w, np.float32), f, lambda x: ctx.progress(0.65 + 0.15 * x, "Checking for crossings"))
    crossings = len(hits)
    if 0 < crossings < 2000:                                    # rounding, which the export mends as well, is no fault of the design
        crossings = settle(np.asarray(w, np.float32), f)[1]
    hollow, pieces = mf.cavities(w, f)
    pr = mf.printing(w, f, labels, up, angle, progress=_part(ctx.progress, 0.8, 0.98))
    area = vertex_area(w, f)
    size = np.select([codes == mf.GAP, codes == mf.FEATURE], [room, wide], wall)
    held = walls & (wall < 5.9)
    return {"spots": mf.spots(w, f, codes, size), "wall_min": float(wall[held].min()) if held.any() else None,
            "area": {k: float(area[codes == c].sum()) for k, c in (("wall", mf.WALL), ("feature", mf.FEATURE), ("gap", mf.GAP))},
            "crossings": int(crossings), "nonmanifold": r["nonmanifold_edges"], "pieces": pieces, "hollows": hollow, "volume": abs(topology.volume(w, f)),
            "print": {"size": pr.size.tolist(), "area": pr.area, "inner_area": pr.inner_area, "islands": pr.islands[:60], "island_count": len(pr.islands)}}, \
        {"codes": codes, "hanging": pr.hanging.astype(np.uint8)}


@op("print_direction")
def print_direction(ctx, meta, arrays):
    _, m, v, f = objects(meta, arrays)[0]
    up = mf.best_way_up(solid.apply_matrix(m, v), f, _labels(arrays, v), float(meta.get("params", {}).get("angle", 45)))
    return {"up": [float(x) for x in up]}, {}


def _away(surf, bad, rounds):
    """1 far from the marked points, falling to 0 at and around them."""
    near = bad.astype(float)
    if bad.any():
        for _ in range(rounds):
            near = np.maximum(near, surf.average @ near)
    return 1 - np.clip(near * 3, 0, 1)


@op("compensate")
def compensate(ctx, meta, arrays):
    """
    The pattern to print: polishing allowance first, then larger by the shrinkage of the casting
    and the error of the printer. Vertices come back in world coordinates, scaled about `centre`.
    """
    name, m, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    cast, polish = _number(p, "cast", 0, -5, 15), _number(p, "polish", 0, 0, 0.5)
    pr = [_number({"print": x}, "print", 0, -5, 10) for x in (list(p.get("print", (0, 0, 0))) + [0, 0, 0])[:3]]
    if not cast and not polish and not any(pr):
        raise GeometryError("Every compensation is zero, so there is nothing to change.")
    _closed(name, v, f)
    w = solid.apply_matrix(m, v)
    before, moved = abs(topology.volume(w, f)), 0.0
    if polish:
        grown, move = mf.polish_allowance(w, f, _labels(arrays, v), polish, progress=_part(ctx.progress, 0, 0.7))
        ctx.progress(0.75, "Checking the new surface")
        surf, bad = mf.Surface(w, f), np.zeros(len(v), bool)
        for i in range(5):
            trial, left = settle(np.asarray(w + (grown - w) * _away(surf, bad, 4 + 3 * i)[:, None], np.float32), f)
            if not left:
                break
            # stand back where neighbouring parts would run into each other
            bad[f[self_intersections(trial, f)].ravel()] = True
        grown = trial
        moved = float(np.linalg.norm(grown - w, axis=1).max())
        w = grown
    k = mf.factors(cast, pr)
    c = np.asarray(p.get("centre", (w.min(axis=0) + w.max(axis=0)) / 2), float)
    w = (w - c) * k + c
    ctx.progress(0.85, "Checking the new surface")
    w, left = settle(w, f)
    return {"factors": k.tolist(), "polish_moved": moved, "volume_before": before, "volume": abs(topology.volume(w, f)), "crossings": int(left),
            "size": np.ptp(w, axis=0).tolist()}, {**mesh_arrays([(w, f)]), **({"labels0": arrays["labels0"]} if _labels(arrays, v) is not None else {})}

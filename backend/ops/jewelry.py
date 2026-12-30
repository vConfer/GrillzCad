"""
Stones, prongs, text and logos.

A setting is only a description (points on the surface, sizes, outlines) until set_jewelry turns
it into metal. Stones and prongs travel as rows of 8 numbers in the coordinates of the object:
surface point, axis, diameter, and the stone's own height offset or the prong's height.
"""
import os
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from backend.fonts import FontError, FontStore
from backend.geometry import curves, jewelry, lettering, pave, solid, topology
from backend.geometry.shell import INNER
from backend.geometry.charts import ChartError
from backend.geometry.gems import Gem, ProngShape, Seat, SettingError, read_settings
from backend.geometry.shell import Nearest
from backend.ops import GeometryError, mesh_arrays, objects, op


def _settings(p):
    try:
        return read_settings(Gem, p.get("gem")), read_settings(Seat, p.get("seat"))
    except SettingError as e:
        raise GeometryError(str(e)) from None


def _rows(arrays, name):
    a = arrays.get(name)
    return np.zeros((0, 8)) if a is None else np.asarray(a, np.float64).reshape(-1, 8)


def _labels(arrays, v, name="labels0"):
    lab = arrays.get(name)
    return None if lab is None or len(lab) != len(v) else lab.astype(np.int64)


def _fine(v, f, labels, size=0.5):
    """Coarse solids, such as a cube of 12 triangles, get enough points to work with."""
    edge = np.linalg.norm(v[f[:, 0]] - v[f[:, 1]], axis=1)
    if np.percentile(edge, 95) <= 1.5 * size or len(f) > 400_000:
        return v, f, labels
    try:
        s = solid.to_solid(v, f)
    except solid.NotSolid:
        return v, f, labels
    if s.surface_area() > 60_000:
        size = 1.5
    nv, nf = solid.from_solid(s.refine_to_length(size))
    from backend.ops import carry_labels
    return nv, nf, None if labels is None else carry_labels(v, f, labels, nv).astype(np.int64)


def _areas(objs, p, arrays):
    """
    Pieces of surface for stones. area: teeth (needs the scan as second object and `teeth`, or `spot`),
    spot or spots (the even areas around points), mask, or curve (inside a closed curve).
    """
    _, m, v, f = objs[0]
    labels, area = _labels(arrays, v), p.get("area")
    spot = np.asarray(p["spot"], float) if p.get("spot") is not None else None
    if area in ("mask", "curve"):
        if area == "mask":
            mask = arrays.get("mask0")
            chosen = mask > 0.5 if mask is not None and len(mask) == len(v) else np.zeros(len(v), bool)
        else:
            try:
                chosen = curves.region_inside(v, f, np.asarray(arrays.get("curve", ()), float).reshape(-1, 3))
            except curves.CurveError as e:
                raise GeometryError(str(e)) from None
        if labels is not None:
            chosen = chosen & (labels != INNER)                               # never on the fitting surface
        if chosen.sum() < 20:
            raise GeometryError("Paint the area with the Mask brush first." if area == "mask" else "The curve does not enclose an area.")
        sel = f[chosen[f].all(axis=1)]
        part = topology.face_components(sel) if len(sel) else np.zeros(0, int)
        areas = {k: sel[part == k] for k in np.unique(part) if (part == k).sum() > 30}
    elif area == "teeth" and len(objs) > 1:
        _, sm, sv, _ = objs[1]
        sl = _labels(arrays, sv, "labels1")
        if sl is None or not sl.any():
            raise GeometryError("The scan of this grill has no teeth marked any more.")
        world = solid.apply_matrix(m, v)
        areas = pave.tooth_fronts(world, f, labels, solid.apply_matrix(sm, sv), sl)
        if spot is not None:                                              # only the tooth that was clicked
            best = min(areas, key=lambda k: np.linalg.norm(v[areas[k]].mean(axis=1) - spot, axis=1).min(), default=None)
            areas = {best: areas[best]} if best is not None else {}
    elif spot is not None:
        v, f, labels = _fine(v, f, labels)
        areas = {0: pave.around(v, f, labels, spot)}
    elif p.get("spots"):                                                  # one area for each spot that is not in an earlier one
        v, f, labels = _fine(v, f, labels)
        areas = {}
        for q in np.asarray(p["spots"], float).reshape(-1, 3)[:2000]:
            if len(areas) >= 32:
                break
            if not any(len(a) and np.linalg.norm(v[a[:, 0]] - q, axis=1).min() < 0.5 for a in areas.values()):
                areas[len(areas) + 1] = pave.around(v, f, labels, q)
    else:
        raise GeometryError("Click on the metal to choose where the stones go.")
    areas = {k: a for k, a in areas.items() if len(a) > 8}
    if not areas:
        raise GeometryError("No free front surface was found here.")
    return v, f, labels, areas


@op("stone_fill")
def stone_fill(ctx, meta, arrays):
    """
    Fill areas with stones of `diameter`, and what is left with smaller ones down to `smallest`.
    thick: leave out sizes that the wall does not carry.
    """
    objs = objects(meta, arrays)
    m = objs[0][1]
    p = meta.get("params", {})
    gem, seat = _settings(p)
    d = float(p.get("diameter", 1.3))
    margin = float(np.clip(p.get("margin", 0.2), 0, 5))
    pattern = p.get("pattern", "pave")
    smallest = float(p.get("smallest") or d)
    if not 0.3 <= d <= 10 or not 0.3 <= smallest <= 10 or pattern not in pave.PATTERNS:
        raise GeometryError("The stone size or pattern is not valid.")
    ctx.progress(0.03, "Looking at the surface")
    v, f, labels, areas = _areas(objs, p, arrays)
    sizes = [d] + [round(float(x), 2) for x in np.arange(np.floor(d * 10 + 1e-6) / 10, smallest - 0.001, -0.1) if x < d - 0.02]
    metal = (jewelry.Metal(v, f, labels), jewelry.Metal(v, f, labels, 0.2)) if p.get("thick") else None
    up = m[:3, :3].T @ [0, 1.0, 0]
    if metal and len(sizes) > 1:                                          # a thin wall: the pattern itself in a size that it carries
        ctx.progress(0.06, "Measuring the wall")
        first = pave.carried(v, list(areas.values()), sizes, gem, seat, metal[1], up)
        sizes = sizes[first or 0:]
    old = _rows(arrays, "stones")
    op_, on, od, ol = jewelry.axes(old)
    gone = np.zeros(len(old), bool)
    if len(old):                                                          # stones in the filled areas are replaced
        near = Nearest(v, f, 0.2)
        _, face, _ = near.query(op_)
        inside = np.zeros(len(v), bool)
        for a in areas.values():
            inside[a.ravel()] = True
        gone = inside[f[face]].any(axis=1)
        if p.get("area") == "teeth" and p.get("spot") is None:            # whole teeth: also what a former fill left on their edges
            gone |= cKDTree(v[inside]).query(op_)[0] < 1.0
    keep = np.flatnonzero(~gone)
    gp = list(op_[keep] - on[keep] * (np.array([seat.girdle_depth(x, gem) for x in od[keep]]) - ol[keep])[:, None]) if len(keep) else []
    gd = list(od[keep])
    new, tight, looks = [], 0, []
    for i, (k, a) in enumerate(areas.items()):
        ctx.progress(0.1 + 0.88 * i / len(areas), f"Placing stones, area {i + 1} of {len(areas)}")
        try:
            q, n, size, _, look = pave.cover(v, a, sizes, gem, seat, margin, pattern, float(p.get("angle", 0)), (np.array(gp).reshape(-1, 3), gd), up, metal)
        except ChartError as e:
            if len(areas) == 1:
                raise GeometryError(str(e)) from None
            continue
        tight += not len(q)
        new.append(np.c_[q, n, size])
        looks.append(look)
        gp += list(q - n * np.array([seat.girdle_depth(x, gem) for x in size]).reshape(-1, 1))
        gd += list(size)
    out = np.vstack(new) if new else np.zeros((0, 7))
    if not len(out):
        raise GeometryError(f"A {d:g} mm stone does not fit in this area with a {margin:g} mm rim.")
    return {"areas": len(areas), "main": sizes[0], "empty": tight, "bare": max(x["bare"] for x in looks), "covered": float(np.mean([x["covered"] for x in looks]))}, \
        {"stones": out[:, :6].astype(np.float32), "sizes": out[:, 6].astype(np.float32), "gone": np.flatnonzero(gone).astype(np.uint32)}


@op("stone_chart")
def stone_chart(ctx, meta, arrays):
    """
    Flat maps of the areas, for editing the layout in 2D. For every area: picture elements of `step` mm with
    the point (p) and direction (n) on the metal, whether they belong to the area (mask), and its outline.
    """
    objs = objects(meta, arrays)
    m = objs[0][1]
    p = meta.get("params", {})
    ctx.progress(0.05, "Looking at the surface")
    v, f, _, areas = _areas(objs, p, arrays)
    up = m[:3, :3].T @ [0, 1.0, 0]
    from skimage.measure import find_contours
    out, data, k = [], {}, 2
    for i, (key, a) in enumerate(areas.items()):
        ctx.progress(0.1 + 0.85 * i / len(areas), f"Laying flat, area {i + 1} of {len(areas)}")
        try:
            c = pave.Chart(v, a, up)
        except ChartError:
            continue
        if c.flipped > 0.02:
            continue
        c.tidy(0.35)
        c.calm_normals(0.4)
        lines = [c.lo + x * c.pitch for x in find_contours(c.mask.astype(float), 0.5) if len(x) > 20]
        j = len(out)
        data[f"p{j}"], data[f"n{j}"] = c.p[::k, ::k].astype(np.float32), c.n[::k, ::k].astype(np.float32)
        data[f"m{j}"] = c.mask[::k, ::k].astype(np.uint8)
        out.append({"key": int(key), "lo": c.lo.tolist(), "step": c.pitch * k, "size": list(data[f"m{j}"].shape), "area": float(c.mask.sum() * c.pitch ** 2),
                    "outline": [np.round(x[:: 3], 3).tolist() for x in lines], "stretch": float(np.percentile(c.stretch, 95))})
    if not out:
        raise GeometryError("This surface could not be laid flat. Choose a smaller area.")
    return {"areas": out}, data


@op("stone_row")
def stone_row(ctx, meta, arrays):
    """One row of stones along a drawn curve."""
    _, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    gem, seat = _settings(p)
    c = np.asarray(arrays.get("curve", ()), float).reshape(-1, 3)
    if len(c) < 2:
        raise GeometryError("Draw a curve on the metal first.")
    try:
        q, n = pave.along(c, bool(p.get("closed")), Nearest(v, f, 0.15), float(p.get("diameter", 1.3)), gem, seat, bool(p.get("spread", True)))
    except curves.CurveError as e:
        raise GeometryError(str(e)) from None
    return {}, {"stones": np.c_[q, n].astype(np.float32)}


@op("stone_check")
def stone_check(ctx, meta, arrays):
    """How much metal is left around every seat."""
    _, _, v, f = objects(meta, arrays)[0]
    gem, seat = _settings(meta.get("params", {}))
    try:
        c = jewelry.check(jewelry.Metal(v, f, _labels(arrays, v)), _rows(arrays, "stones"), gem, seat)
    except SettingError as e:
        raise GeometryError(str(e)) from None
    big = lambda x: np.where(np.isfinite(x), x, 99).astype(np.float32)
    return jewelry.verdict(c, seat, gem), {"left": big(c["left"]), "between": big(c["between"])}


def _letters(v, f, labels, items, ctx=None):
    fonts = FontStore(os.environ.get("GCAD_DATA_DIR") or Path.home() / "GrandCouerCAD")
    v2, f2, l2 = _fine(v, f, labels, 0.4)
    out = []
    for i, item in enumerate(items):
        if ctx:
            ctx.progress(0.1 + 0.8 * i / len(items), "Shaping the letters")
        try:
            path = fonts.path(item.get("font")) if item.get("kind") != "logo" else None
            out.append(lettering.place(v2, f2, l2, item, path))
        except (lettering.LetteringError, FontError) as e:
            raise GeometryError(str(e), object_index=None) from None
        except (TypeError, ValueError, KeyError) as e:
            raise GeometryError(f"The text settings are not valid ({e}).") from None
    return out


def _wall_under(v, f, labels, made, item):
    """Smallest distance from the letters to the inner or far side of the metal."""
    metal = jewelry.Metal(v, f, labels, 0.12)
    n = np.asarray(item["n"], float)
    pts = np.vstack([solid.from_solid(x.solid)[0] for x in made.letters])
    d, k = metal.tree.query(pts, k=1)
    near = metal.near(np.median(pts, axis=0), np.linalg.norm(np.ptp(pts, axis=0)) / 2 + 2)
    far = near[metal.inner[near]] if metal.inner.any() else near[metal.n[near] @ (n / np.linalg.norm(n)) < -0.2]
    if not len(far):
        return None
    from scipy.spatial import cKDTree
    d, k = cKDTree(metal.p[far]).query(pts, workers=-1)
    side = np.einsum("ij,ij->i", pts - metal.p[far][k], metal.n[far][k])
    return float(np.where(side > 0, -d, d).min())


@op("lettering")
def make_lettering(ctx, meta, arrays):
    """Preview of one text or logo: its solid, the box of every letter, and measurements."""
    _, _, v, f = objects(meta, arrays)[0]
    item = meta.get("params", {}).get("item") or {}
    labels = _labels(arrays, v)
    r = _letters(v, f, labels, [item], ctx)[0]
    ctx.progress(0.9, "Measuring")
    vs, fs, at = [], [], 0
    for x in r.letters:
        a, b = solid.from_solid(x.solid)
        vs.append(a)
        fs.append(b + at)
        at += len(a)
    return {"letters": [{"name": x.name, "box": x.outline.round(4).tolist()} for x in r.letters], "width": r.width, "height": r.height,
            "thinnest": r.thinnest, "stretch": r.stretch, "wall": _wall_under(v, f, labels, r, item)}, \
        mesh_arrays([(np.vstack(vs), np.vstack(fs))])


@op("logo_outlines")
def logo_outlines(ctx, meta, arrays):
    """Outlines of an SVG file (array `file`) or of a picture (array `ink`, rows x columns from 0 to 1)."""
    try:
        if "file" in arrays:
            c = lettering.svg_outlines(arrays["file"].tobytes())
        else:
            w = int(meta.get("params", {}).get("width", 0))
            ink = np.asarray(arrays.get("ink", ()), np.float32)
            if w < 2 or ink.size % w or ink.size < 4:
                raise GeometryError("The picture could not be read.")
            c = lettering.image_outlines(ink.reshape(-1, w))
    except lettering.LetteringError as e:
        raise GeometryError(str(e)) from None
    return {"contours": [p.round(5).ravel().tolist() for p in c]}, {}


@op("set_jewelry")
def set_jewelry(ctx, meta, arrays):
    """Prongs and raised letters joined with the metal, seats and engraved letters cut out of it."""
    name, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    gem, seat = _settings(p)
    labels, stones, prongs, items = _labels(arrays, v), _rows(arrays, "stones"), _rows(arrays, "prongs"), p.get("items") or []
    if not len(stones) and not len(prongs) and not items:
        raise GeometryError("Place a stone, a prong or a text first.")
    ctx.progress(0.02, "Starting")
    letters = [(x.solid, bool(i.get("raised", True))) for i, r in zip(items, _letters(v, f, labels, items)) for x in r.letters]
    try:
        shape = read_settings(ProngShape, p.get("prong"))
        nv, nf, r = jewelry.build(v, f, stones, prongs, letters, gem, seat, shape, labels, name, ctx.progress)
        if len(stones):
            r["check"] = jewelry.verdict(jewelry.check(jewelry.Metal(v, f, labels), stones, gem, seat), seat, gem)
    except solid.NotSolid as e:
        raise GeometryError(f"{e} Stones and text need a closed solid. Repair it first.", "repair", 0) from None
    except SettingError as e:
        raise GeometryError(str(e)) from None
    a = topology.analyze(nv, nf)
    r.update(stones=len(stones), prongs=len(prongs), letters=len(letters), watertight=a["watertight"])
    return {"report": r, "mesh": a}, mesh_arrays([(nv, nf)])

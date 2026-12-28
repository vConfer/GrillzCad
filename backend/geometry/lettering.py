"""
Letters and logos as solids that follow a surface.

Outlines come from a font, an SVG file or a picture. The surface around the text is unrolled to a
flat map (charts.Chart), the outlines are laid out on that map in millimetres, turned into plates,
and every point of a plate is put back at the same place of the surface and the wanted height
above it. Letters therefore bend with the metal but keep their size, and cannot flip or mirror.
"""
import io
from dataclasses import dataclass, field

import manifold3d as m3
import numpy as np
from scipy import ndimage

from backend.geometry.charts import Chart, ChartError
from backend.geometry.pave import outward
from backend.geometry.segmentation import Surface
from backend.geometry.repair import compact
from backend.geometry.shell import INNER, Nearest

MAX_POINTS = 60_000


class LetteringError(ValueError):
    pass


# ---- outlines -------------------------------------------------------------------------------------
def _area2(p):
    return float(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - p[:, 1] * np.roll(p[:, 0], -1)))


class Font:
    def __init__(self, path):
        from fontTools.ttLib import TTFont, TTLibError
        try:
            self.font = TTFont(path, fontNumber=0, lazy=True)
            self.glyphs, self.cmap = self.font.getGlyphSet(), self.font.getBestCmap() or {}
            self.metrics = self.font["hmtx"]
        except (TTLibError, KeyError, OSError, AttributeError) as e:
            raise LetteringError(f"This font could not be read ({e}).") from None
        self.kerning = {}
        if "kern" in self.font:
            for t in self.font["kern"].kernTables:
                self.kerning.update(getattr(t, "kernTable", {}))
        em = self.font["head"].unitsPerEm
        cap = [self.contours(c) for c in "HXO" if ord(c) in self.cmap]
        top = [max(p[:, 1].max() for p in c) for c in cap if c]
        self.cap = top[0] if top else 0.7 * em

    def contours(self, char):
        """Closed polylines in font units."""
        from fontTools.pens.recordingPen import DecomposingRecordingPen
        name = self.cmap.get(ord(char))
        if name is None:
            raise LetteringError(f"This font has no '{char}'.")
        pen = DecomposingRecordingPen(self.glyphs)
        self.glyphs[name].draw(pen)
        out, cur, at = [], [], None
        t = np.linspace(0, 1, 13)[1:, None]
        for what, a in pen.value:
            if what == "moveTo":
                cur = [a[0]]
            elif what == "lineTo":
                cur.append(a[0])
            elif what == "curveTo":
                p0, (p1, p2, p3) = np.array(cur[-1], float), (np.array(x, float) for x in a)
                cur += list(map(tuple, (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3))
            elif what == "qCurveTo":
                pts = [np.array(x, float) for x in a if x is not None]
                if a[-1] is None:                                    # closed curve without a point on it
                    start = (pts[-1] + pts[0]) / 2
                    cur, pts = [tuple(start)], pts + [start]
                p0 = np.array(cur[-1], float)
                for k in range(len(pts) - 1):
                    end = pts[-1] if k == len(pts) - 2 else (pts[k] + pts[k + 1]) / 2
                    cur += list(map(tuple, (1 - t) ** 2 * p0 + 2 * (1 - t) * t * pts[k] + t ** 2 * end))
                    p0 = end
            elif what in ("closePath", "endPath") and len(cur) > 2:
                out.append(np.array(cur, float))
                cur = []
        return out

    def advance(self, char):
        return self.metrics[self.cmap[ord(char)]][0]

    def pair(self, a, b):
        return self.kerning.get((self.cmap.get(ord(a)), self.cmap.get(ord(b))), 0)


def text_outlines(font: Font, text, size, spacing=0.0):
    """
    [(character, shape with its centre at the origin, centre)] in mm, centred as a whole.
    size: height of the capitals. Lines are centred under each other.
    """
    k = size / font.cap
    out = []
    lines = text.replace("\r", "").split("\n")
    for row, line in enumerate(lines):
        x, made = 0.0, []
        for i, c in enumerate(line):
            if ord(c) < 32:
                continue
            if i:
                x += font.pair(line[i - 1], c) * k
            shape = m3.CrossSection.non_zero([p * k for p in font.contours(c)]) if not c.isspace() else None
            made.append((c, shape, x))
            x += font.advance(c) * k + spacing
        width = x - spacing
        y = ((len(lines) - 1) / 2 - row) * 1.45 * size - size / 2
        for c, shape, at in made:
            if shape is None or shape.is_empty():
                continue
            b = shape.bounds()
            cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            out.append((c, shape.translate([-cx, -cy]), np.array([at + cx - width / 2, cy + y])))
    if not out:
        raise LetteringError("Type some text first.")
    return out


def logo_shape(contours, size):
    """Contours in any unit as one shape, `size` mm high, centred."""
    pts = [np.asarray(c, float).reshape(-1, 2) for c in contours]
    pts = [p for p in pts if len(p) > 2]
    if not pts or not all(np.isfinite(p).all() for p in pts):
        raise LetteringError("This logo has no closed shapes.")
    a = np.vstack(pts)
    lo, hi = a.min(axis=0), a.max(axis=0)
    k = size / max(hi[1] - lo[1], 1e-9)
    return m3.CrossSection.even_odd([(p - (lo + hi) / 2) * k for p in pts])


def _as_contours(shape: m3.CrossSection):
    """Polygons with a height of 1, centred, y up."""
    if shape.is_empty():
        raise LetteringError("Nothing to use was found in this file.")
    b = shape.bounds()
    size = max(b[2] - b[0], b[3] - b[1])
    shape = shape.simplify(size * 4e-4)
    polys = [np.asarray(p) for p in shape.to_polygons() if abs(_area2(np.asarray(p))) > 2e-6 * size ** 2]
    if not polys:
        raise LetteringError("Nothing to use was found in this file.")
    if sum(map(len, polys)) > MAX_POINTS:
        raise LetteringError("This logo is too detailed. Use a simpler version.")
    mid, k = np.array([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]), 1 / max(b[3] - b[1], 1e-9)
    return [(p - mid) * k for p in polys]


def svg_outlines(data: bytes):
    """Filled shapes and lines of an SVG file as one silhouette. White shapes cut out what lies under them."""
    from svgelements import SVG, Color, Path, Shape
    try:
        root = SVG.parse(io.StringIO(data.decode("utf-8-sig", "replace")), reify=True)
    except Exception as e:
        raise LetteringError(f"This SVG file could not be read ({type(e).__name__}).") from None
    whole, texts, found = m3.CrossSection(), 0, 0
    ink = lambda c: c is not None and c.value is not None and (c.alpha is None or c.alpha > 25)
    white = lambda c: min(c.red, c.green, c.blue) > 235
    for e in root.elements():
        if type(e).__name__ == "Text":
            texts += 1
        if not isinstance(e, Shape) or str(e.values.get("display")) == "none" or str(e.values.get("visibility")) == "hidden":
            continue
        lines = []
        for sub in Path(e).as_subpaths():
            pts = _flat(Path(sub))
            if len(pts) > 1:
                lines.append(pts)
        if not lines:
            continue
        found += 1
        fill = e.fill if isinstance(e.fill, Color) else None
        fill = Color("black") if fill is None and "fill" not in e.values else fill
        if ink(fill):
            loops = [p for p in lines if len(p) > 2]
            if loops:
                rule = m3.CrossSection.even_odd if str(e.values.get("fill-rule")) == "evenodd" else m3.CrossSection.non_zero
                s = rule(loops)
                whole = whole - s if white(fill) else whole + s
        if ink(e.stroke) and (e.stroke_width or 0) > 0:
            s = _stroked(lines, float(e.stroke_width) / 2)
            whole = whole - s if white(e.stroke) else whole + s
    if whole.is_empty() and texts:
        raise LetteringError("This SVG only holds text. Convert the text to paths in the drawing program first, or use the Text tool.")
    return _as_contours(whole.mirror([0, 1]))              # SVG counts y downwards


def _flat(path, steps=16):
    out = []
    for s in path:
        kind = type(s).__name__
        if kind == "Move" or s.start is None:
            if s.end is not None:
                out.append((s.end.x, s.end.y))
        elif kind in ("Line", "Close"):
            if s.end is not None:
                out.append((s.end.x, s.end.y))
        else:
            out += [(p[0], p[1]) for p in np.asarray(s.npoint(np.linspace(0, 1, steps + 1)[1:]))]
    a = np.array(out, float).reshape(-1, 2)
    return a[np.r_[True, np.linalg.norm(np.diff(a, axis=0), axis=1) > 1e-9]] if len(a) else a


def _stroked(lines, r):
    parts = []
    for p in lines:
        for q in p:
            parts.append(m3.CrossSection.circle(r, 16).translate(list(q)))
        for a, b in zip(p[:-1], p[1:]):
            n = np.array([a[1] - b[1], b[0] - a[0]])
            n = n / np.linalg.norm(n) * r
            parts.append(m3.CrossSection.non_zero([np.array([a - n, b - n, b + n, a + n])]))
    return m3.CrossSection.batch_boolean(parts, m3.OpType.Add)


def image_outlines(ink, smooth=0.8):
    """Silhouette of a picture: ink is (rows, columns) from 0 to 1, row 0 on top."""
    from skimage.measure import find_contours
    a = np.pad(np.asarray(ink, float), 3)
    lines = find_contours(ndimage.gaussian_filter(a, smooth), 0.5)
    if not lines:
        raise LetteringError("The picture is empty at this setting. Change the threshold or turn on Invert.")
    if sum(map(len, lines)) > 40 * MAX_POINTS:
        raise LetteringError("The picture is too noisy. Use one with clear dark and light areas.")
    return _as_contours(m3.CrossSection.even_odd([np.stack([p[:-1, 1], -p[:-1, 0]], 1) for p in lines if len(p) > 3]))


def thinnest(shape: m3.CrossSection, most=1.5):
    """Width of the thinnest stroke in mm. Pointed ends and corners do not count."""
    def survives(w):
        # what a disc of width w cannot reach, corners left out
        lost = shape - shape.offset(-w / 2).offset(0.76 * w)
        return max((x.area() for x in lost.decompose()), default=0.0) < min(0.6 * w * w, 0.08 * shape.area())
    if survives(most):
        return most
    lo, hi = 0.01, most
    for _ in range(8):
        m = np.sqrt(lo * hi)
        lo, hi = (m, hi) if survives(m) else (lo, m)
    return float(lo)


# ---- on the surface -------------------------------------------------------------------------------
@dataclass
class Letter:
    solid: m3.Manifold
    name: str
    outline: np.ndarray          # corners of its box on the surface, for picking


@dataclass
class Lettering:
    letters: list = field(default_factory=list)
    width: float = 0.0
    height: float = 0.0
    thinnest: float = 0.0
    stretch: float = 0.0


def patch_faces(v, f, labels, p, n0, radius):
    """Free, outward surface around p, reaching `radius` mm."""
    close = np.linalg.norm(v - p, axis=1) < radius + 1
    f = f[close[f].any(axis=1)]
    used, f = np.unique(f, return_inverse=True)
    f = f.reshape(-1, 3)
    middle = outward(v) if labels is not None else None
    v = v[used]
    labels = labels[used] if labels is not None else None
    if not len(f):
        raise LetteringError("There is no surface at this spot.")
    surf = Surface(v, f)
    rounds = int(np.clip((0.4 / np.median(surf.length)) ** 2, 1, 30))
    n = surf.smooth(surf.n, rounds)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    ok = n @ n0 > 0.3
    grill = labels is not None and (labels == INNER).any()
    if grill:
        out = middle[used]
        if n0 @ out[np.linalg.norm(v - p, axis=1).argmin()] > 0.4:      # the front of a grill turns with the arch
            ok = np.einsum("ij,ij->i", n, out) > 0.3
        ok &= labels != INNER
    ok &= np.linalg.norm(v - p, axis=1) < radius
    sel = f[ok[f].all(axis=1)]
    if not len(sel):
        raise LetteringError("There is no free surface at this spot.")
    from backend.geometry import topology
    part = topology.face_components(sel)
    return used[sel[part == part[np.linalg.norm(v[sel].mean(axis=1) - p, axis=1).argmin()]]]


def place(v, f, labels, item, font_path=None):
    """
    item: dict with p, n, up (object coordinates), kind text | logo, text or contours, size, spacing, height,
    raised, angle, even (mm), letters {index: {dx, dy, turn, scale}}.
    """
    num = lambda k, d, lo, hi: float(np.clip(float(item.get(k, d)), lo, hi))
    size, height = num("size", 3, 0.3, 60), num("height", 0.3, 0.05, 5)
    if item.get("kind") == "logo":
        parts = [("Logo", logo_shape(item.get("contours") or [], size), np.zeros(2))]
    else:
        parts = text_outlines(Font(font_path), str(item.get("text", ""))[:200], size, num("spacing", 0, -5, 30))
    own = item.get("letters") or {}
    laid = []
    a0 = np.radians(num("angle", 0, -360, 360))
    turn0 = np.array([[np.cos(a0), np.sin(a0)], [-np.sin(a0), np.cos(a0)]])
    for i, (name, shape, at) in enumerate(parts):
        o = own.get(str(i)) or {}
        if o.get("scale"):
            shape = shape.scale([float(o["scale"])] * 2)
        at = at + [float(o.get("dx", 0)), float(o.get("dy", 0))]
        laid.append((name, shape.rotate(float(o.get("turn", 0)) + np.degrees(a0)).translate(list(at @ turn0))))
    box = np.array([s.bounds() for _, s in laid])
    reach = np.abs(box).max()
    p, n = np.asarray(item["p"], float), np.asarray(item["n"], float)
    n /= max(np.linalg.norm(n), 1e-9)
    even = num("even", 0.4, 0, 6)
    sel = patch_faces(v, f, labels, p, n, 1.45 * reach + 1.5 + even)
    try:
        chart = Chart(v, sel, item.get("up") or (0, 1, 0), p, pitch=0.05 if reach < 15 else 0.08)
    except ChartError as e:
        raise LetteringError(str(e)) from None
    if even > 0:
        chart = chart.evened(even, item.get("up") or (0, 1, 0))
    real = Nearest(*compact(v, sel), 0.15)
    raised = bool(item.get("raised", True))
    out = Lettering(thinnest=min(thinnest(s) for _, s in laid))
    out.width, out.height = float(box[:, 2].max() - box[:, 0].min()), float(box[:, 3].max() - box[:, 1].min())
    detail = float(np.clip(size / 25, 0.06, 0.2))
    off = [name for name, s in laid if not chart.inside(np.vstack(s.to_polygons())).all()]
    if off:
        what = "The logo reaches" if item.get("kind") == "logo" else f"{', '.join(repr(x) for x in off[:6])} {'reaches' if len(off) == 1 else 'reach'}"
        raise LetteringError(f"{what} past the edge of the surface. Make it smaller or move it.")

    def standoff(q):
        """How far the evened surface stands off the real one."""
        at, nn = chart.lift(q)
        _, face, bary = real.query(at)
        return np.einsum("ij,ij->i", at - real.interpolate(real.v, face, bary), nn)
    worst = 0.0
    for name, s in laid:
        s = s.simplify(0.004)
        pts = np.vstack(s.to_polygons())
        b = s.bounds()
        g = np.stack(np.meshgrid(np.arange(b[0], b[2], 0.1), np.arange(b[1], b[3], 0.1)), -1).reshape(-1, 2)
        gap = standoff(np.vstack([pts, g])) if even > 0 else np.zeros(1)
        if raised:
            low, high = -(0.2 + max(0.0, gap.max())), height
        else:
            low, high = -height, 0.3 + max(0.0, -gap.min())
        solid = s.extrude(high - low).refine_to_length(detail)

        def bend(q):
            at, nn = chart.lift(q[:, :2])
            return at + nn * (q[:, 2:3] + low)
        flat = solid.volume()
        solid = solid.warp_batch(bend)
        if solid.is_empty() or solid.volume() < 0.3 * flat:
            raise LetteringError(f"The surface under '{name}' is too uneven. Raise Even out, or move it.")
        corner = np.array([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]])
        at, nn = chart.lift(corner)
        out.letters.append(Letter(solid, name, at + nn * max(high, 0.05)))
        # real length of a step on the surface against its length on the map
        e = 0.2
        inside = g[s_inside(s, g)] if len(g) else g
        for d in ([e, 0], [0, e]):
            if len(inside):
                step = np.linalg.norm(chart.look(chart.p, inside + d) - chart.look(chart.p, inside), axis=1) / e
                worst = max(worst, float(np.percentile(np.abs(step - 1), 98)))
    out.stretch = worst
    return out


def s_inside(shape, g):
    """Which grid points lie inside a flat shape."""
    from skimage.measure import points_in_poly
    odd = np.zeros(len(g), bool)
    for p in shape.to_polygons():
        odd ^= points_in_poly(g, np.asarray(p))
    return odd

"""
Stones packed on a curved surface.

An area is unrolled to a chart, a pattern is laid on it, and then the stones are pushed apart
until the real distances between their girdles in space are right. So the spacing holds on
the curved metal, not only on the flat map, and nothing is projected along one direction.
"""
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import topology
from backend.geometry.charts import Chart, ChartError, largest_piece
from backend.geometry.segmentation import Surface
from backend.geometry.shell import CUT, INNER

TOLERANCE = 0.004


# ---- areas ------------------------------------------------------------------------------------
def outward(v, labels=None, scan_v=None, scan_labels=None):
    """Horizontal direction away from the middle of the arch, for every vertex."""
    ref = v if scan_v is None else scan_v[scan_labels > 0]
    back = ref[:, 2].min() - 5
    cx = (ref[:, 0].min() + ref[:, 0].max()) / 2 if np.ptp(ref[:, 0]) > 25 else 0.0
    d = np.stack([v[:, 0] - cx, np.zeros(len(v)), v[:, 2] - back], 1)
    return d / np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-9)


def tooth_fronts(v, f, labels, scan_v, scan_labels, lean=0.1):
    """
    The front of the metal over each tooth. v, scan_v in the same (world) coordinates.
    Returns {tooth label: faces}. The groove between two teeth lies on the border.
    """
    surf = Surface(v, f)
    n = surf.smooth(surf.n, 3)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    teeth = [t for t in np.unique(scan_labels) if t]
    if not teeth:
        raise ChartError("The scan has no teeth marked.")
    out = np.zeros_like(v)
    # each tooth has its own front: from the middle of the arch through the tooth
    sv, sl = scan_v[scan_labels > 0], scan_labels[scan_labels > 0]
    _, k = cKDTree(sv).query(v, workers=-1)
    near = sl[k]
    whole = outward(np.array([sv[sl == t].mean(axis=0) for t in teeth]), scan_v=scan_v, scan_labels=scan_labels)
    for t, o in zip(teeth, whole):
        out[near == t] = o
    facing = np.einsum("ij,ij->i", n, out)
    free = ~np.isin(labels, (INNER, CUT)) if labels is not None and labels.any() else np.ones(len(v), bool)
    for t, o in zip(teeth, whole):                            # back teeth: the far cusp also looks forward, across the valley
        at = np.flatnonzero(near == t)
        if len(at):
            free[at[_hidden(v[at], o, float(np.median(surf.length)))]] = False
    front = surf.smooth((free & (facing > lean)).astype(float), 3) > 0.5
    # the frame of an open face is narrow all round and stays whole
    opened = {int(t) for t in np.unique(near[labels == CUT])} if labels is not None else set()
    return {int(t): (lambda a: a if t in opened else _body(v, a))(_piece(f, front & free & (near == t))) for t in teeth if (front & free & (near == t)).sum() > 30}


def _hidden(v, out, edge):
    """Points that have metal of the same tooth in front of them, looked at from `out`."""
    side = np.cross(out, [0, 1.0, 0])
    side /= max(np.linalg.norm(side), 1e-9)
    step = max(0.2, 1.5 * edge)
    q = np.stack([v @ side, v @ np.cross(side, out)], 1)
    c = ((q - q.min(axis=0)) / step).astype(int) + 1
    depth = np.full(c.max(axis=0) + 2, -np.inf)
    np.maximum.at(depth, tuple(c.T), v @ out)
    # the lowest of the neighbours, so that steep sides do not count as hidden behind themselves
    return v @ out < ndimage.minimum_filter(depth, 3)[tuple(c.T)] - 0.5


def _piece(f, chosen):
    sel = f[chosen[f].all(axis=1)]
    return largest_piece(sel) if len(sel) else sel


def _body(v, f, neck=1.2):
    """Leaves out what hangs on the area by a strip narrower than about twice `neck`, such as the way round to the far cusp."""
    if not len(f):
        return f
    e = np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1)
    e, count = np.unique(e, axis=0, return_counts=True)
    used, rim = np.unique(f), np.unique(e[count == 1])
    if not len(rim):
        return f
    core = np.zeros(len(v), bool)
    core[used[cKDTree(v[rim]).query(v[used], workers=-1)[0] > neck]] = True
    inner = f[core[f].all(axis=1)]
    if not len(inner):
        return f
    part = topology.face_components(inner)
    size = np.bincount(part)
    far, who = cKDTree(v[inner].mean(axis=1)).query(v[f].mean(axis=1), workers=-1)
    return largest_piece(f[(part[who] == size.argmax()) & (far < 2 * neck)])


def around(v, f, labels, seed, fold=0.75, radius=30.0):
    """
    The even area around a point, for metal without a scan: it ends at folds, such as the groove
    between two teeth, at edges, and at the fitting surface.
    """
    surf = Surface(v, f)
    rounds = int(np.clip((0.35 / np.median(surf.length)) ** 2, 1, 25))
    n = surf.smooth(surf.n, rounds)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    bend = np.einsum("ij,ij->i", n[surf.j] - n[surf.i], surf.d) / surf.length ** 2
    hollow = surf.smooth(surf.per_vertex(-bend), 2)
    start = np.linalg.norm(v - seed, axis=1).argmin()
    ok = (hollow < fold) & (n @ n[start] > 0.3) & (np.linalg.norm(v - seed, axis=1) < radius)
    if labels is not None:
        ok &= ~np.isin(labels, (INNER, CUT))
    sel = f[ok[f].all(axis=1)]
    if not len(sel):
        return sel
    part = topology.face_components(sel)
    return sel[part == part[np.linalg.norm(v[sel].mean(axis=1) - seed, axis=1).argmin()]]


# ---- packing ------------------------------------------------------------------------------------
class Field:
    """A chart prepared for stones of one size."""

    def __init__(self, chart: Chart, d, girdle_depth, pitch, margin, blocked=None):
        """margin: girdle centre to the edge of the area. blocked: (points (n,3), distance to keep (n,)) of stones that stay."""
        if not chart.calm:                                        # once, so that all sizes see the same directions
            chart.calm_normals(0.3 * d)
        self.chart, self.pitch, self.margin, self.depth = chart, pitch, margin, girdle_depth
        self.edge = chart.edge_distance()
        self.room = self.edge - margin
        self.slope = np.stack(np.gradient(ndimage.gaussian_filter(self.edge, 2), chart.pitch), -1)
        girdle = chart.p - girdle_depth * chart.n
        self.girdle = girdle
        du, dv = (ndimage.gaussian_filter(np.gradient(girdle, chart.pitch, axis=k), (1, 1, 0)) for k in (0, 1))
        self.table = np.concatenate([girdle, du, dv, self.room[..., None], self.slope], -1)
        self.blocked = blocked if blocked is not None and len(blocked[0]) else None

    def limit(self, distance):
        """Keep stones where `distance` (mm, a picture of the chart) is positive as well."""
        self.room = np.minimum(self.room, distance)
        self.slope = np.stack(np.gradient(ndimage.gaussian_filter(self.room, 2), self.chart.pitch), -1)
        self.table = np.concatenate([self.table[..., :9], self.room[..., None], self.slope], -1)

    def read(self, q):
        """Girdle point, its change along u and v, room to the edge, and the way inwards; bilinear."""
        t, (h, w) = self.table, self.table.shape[:2]
        c = (q - self.chart.lo) / self.chart.pitch
        i, j = np.clip(c[:, 0], 0, h - 1.001), np.clip(c[:, 1], 0, w - 1.001)
        a, b = i.astype(int), j.astype(int)
        i, j = (i - a)[:, None], (j - b)[:, None]
        x = (t[a, b] * (1 - j) + t[a, b + 1] * j) * (1 - i) + (t[a + 1, b] * (1 - j) + t[a + 1, b + 1] * j) * i
        return x[:, :3], x[:, 3:6], x[:, 6:9], x[:, 9], x[:, 10:12]

    def at(self, q):
        return self.read(q)[0]

    def spread(self, q, rounds, target=1.0, trial=None):
        """
        Push stones apart until they are `target` pitches from each other, keeping them inside.
        trial: number of the layout each stone belongs to, to work on many layouts at once.
        """
        q = q.copy()
        want = self.pitch * target
        apart = 0 if trial is None else np.outer(trial, [1000.0, 0, 0])
        for _ in range(rounds):
            c, a, b, room, _ = self.read(q)
            move = np.zeros_like(c)
            far = c + apart
            pairs = cKDTree(far).query_pairs(want, output_type="ndarray") if len(c) > 1 else []
            if len(pairs):
                d = far[pairs[:, 0]] - far[pairs[:, 1]]
                l = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
                push = ((want - l) * 0.5 / l)[:, None] * d
                for k in range(3):
                    move[:, k] = np.bincount(pairs[:, 0], push[:, k], len(c)) - np.bincount(pairs[:, 1], push[:, k], len(c))
            if self.blocked is not None:
                p, keep = self.blocked
                hit, who = _near(c, p, keep)
                d = c[hit] - p[who]
                l = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
                np.add.at(move, hit, (np.maximum(keep[who] - l, 0) / l)[:, None] * d)
            step = np.stack([(a * move).sum(1), (b * move).sum(1)], 1)
            l = np.linalg.norm(step, axis=1, keepdims=True)
            q += step * np.minimum(1, 0.25 * self.pitch / np.maximum(l, 1e-9)) * 0.8
            for _ in range(2):                                     # back inside the margin
                _, _, _, room, g = self.read(q)
                if room.min() >= 0:
                    break
                q += g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 0.2) * np.clip(-room, 0, 0.5)[:, None]
        return q

    def allowed(self, q):
        """Stones that fit the area, keep off the others, and off each other; worst ones are dropped first."""
        ok = self.read(q)[3] > -0.02
        q = q[ok]
        c = self.at(q)
        if self.blocked is not None and len(q):
            hit, _ = _near(c, self.blocked[0], self.blocked[1] - TOLERANCE)
            free = np.ones(len(q), bool)
            free[hit] = False
            q, c = q[free], c[free]
        while len(q) > 1:
            pairs = cKDTree(c).query_pairs(self.pitch - TOLERANCE, output_type="ndarray")
            if not len(pairs):
                break
            lack = self.pitch - np.linalg.norm(c[pairs[:, 0]] - c[pairs[:, 1]], axis=1)
            worst = np.bincount(pairs.ravel(), np.repeat(lack, 2), len(q)).argmax()
            q, c = np.delete(q, worst, 0), np.delete(c, worst, 0)
        return q

    def evenness(self, q):
        """Mean lack of closeness to the neighbours, 0 = every stone touches six others or the edge."""
        if len(q) < 3:
            return 1.0
        d, _ = cKDTree(self.at(q)).query(self.at(q), k=min(5, len(q)))
        return float(np.mean(d[:, 1:] / self.pitch - 1))

    def widest(self, q):
        """The free spot farthest from every stone, and that distance in pitches."""
        c = self.chart
        spots = np.argwhere(self.room > 0)[:: max(1, int((self.room > 0).sum() // 4000))]
        if not len(spots):
            return None, 0.0
        uv = c.lo + spots * c.pitch
        g = self.girdle[spots[:, 0], spots[:, 1]]
        d = cKDTree(self.at(q)).query(g, workers=-1)[0] if len(q) else np.full(len(uv), 9.0 * self.pitch)
        if self.blocked is not None:
            p, keep = self.blocked
            hit, who = _near(g, p, keep + self.pitch)
            far = np.full(len(g), np.inf)
            np.minimum.at(far, hit, np.linalg.norm(g[hit] - p[who], axis=1) - keep[who] + self.pitch)
            d = np.minimum(d, far)
        k = d.argmax()
        return uv[k], d[k] / self.pitch


def _near(c, p, keep):
    """Pairs (index into c, index into p) closer than keep."""
    if not len(c) or not len(p):
        return np.zeros(0, int), np.zeros(0, int)
    m = cKDTree(c).sparse_distance_matrix(cKDTree(p), float(keep.max()), output_type="ndarray")
    ok = m["v"] < keep[m["j"]]
    return m["i"][ok], m["j"][ok]


def _top_up(field, q, tries=3):
    """Put more stones where the widest gaps are, as long as the others can make room."""
    fails = 0
    while fails < tries:
        spot, gap = field.widest(q)
        if spot is None or gap < 0.72:
            break
        more = field.allowed(field.spread(np.vstack([q, spot]), 90))
        if len(more) > len(q):
            q, fails = more, 0
        else:
            fails = tries if gap < 0.85 else fails + 1
            if fails < tries:                        # shake a little and try again
                q2 = field.allowed(field.spread(q, 40, 1.03))
                q = q2 if len(q2) == len(q) else q
    return q


def _lattice(field, a, b, row, col, angle):
    c = field.chart
    size = (np.array(field.edge.shape) * c.pitch).max()
    n = int(size / min(row, col)) + 3
    i, j = np.meshgrid(np.arange(-n, n + 1), np.arange(-n, n + 1), indexing="ij")
    q = np.stack([(j + 0.5 * (i % 2) + a) * col, (i + b) * row], -1).reshape(-1, 2)
    s, k = np.sin(angle), np.cos(angle)
    q = q @ np.array([[k, s], [-s, k]])
    inside = field.read(q)[3] > -0.3 * field.pitch
    hi = c.lo + np.array(field.edge.shape) * c.pitch
    return q[inside & (q > c.lo).all(1) & (q < hi).all(1)]


def staggered(field, angle=0.0):
    """Pavé: every row sits in the gaps of the row before it."""
    p = field.pitch
    trials = [_lattice(field, a, b, tight * p * np.sqrt(0.75), tight * p, angle + turn)
              for turn in (0, np.pi / 6) for tight in (0.92, 0.96, 1.0) for b in np.arange(4) / 4 for a in (0, 0.25, 0.5, 0.75)]
    who = np.repeat(np.arange(len(trials)), [len(t) for t in trials])
    if not len(who):
        return np.zeros((0, 2))
    every = field.spread(np.vstack(trials), 60, trial=who)
    best = []
    for k in range(len(trials)):
        q = field.allowed(every[who == k])
        best.append((len(q), -field.evenness(q), -k, q))
    best.sort(key=lambda x: x[:3], reverse=True)
    out = []
    for *_, q in best[:3]:
        q = _top_up(field, q)
        out.append((len(q), -field.evenness(q), len(out), q))
    q = max(out, key=lambda x: x[:3])[3]
    even = field.allowed(field.spread(q, 60, 1.02))             # spread the last slack evenly
    return even if len(even) == len(q) else q


def rows(field, angle=0.0):
    """Straight rows from edge to edge: rows share the height evenly, stones share each row evenly."""
    c, p = field.chart, field.pitch
    s, k = np.sin(angle), np.cos(angle)
    turn = np.array([[k, s], [-s, k]])
    spots = c.lo + np.argwhere(field.room > 0) * c.pitch
    if not len(spots):
        return np.zeros((0, 2))
    w = spots @ turn.T
    lo, hi = w[:, 1].min(), w[:, 1].max()
    best = None
    for start in lo + (np.arange(8) + 0.5) / 8 * p:
        q = [_row(field, turn, y, w[:, 0].min(), w[:, 0].max()) for y in np.arange(start, hi, p * 1.005)]
        if not q:
            continue
        q = field.allowed(field.spread(np.vstack(q), 25))
        rank = (len(q), -abs((lo + hi) / 2 - ((q @ turn.T)[:, 1].mean() if len(q) else 0)))
        if best is None or rank > best[0]:
            best = (rank, q)
    return best[1] if best else _row(field, turn, (lo + hi) / 2, w[:, 0].min(), w[:, 0].max())


def straight(field, angle=0.0, choices=1):
    """
    Pavé in one even honeycomb over the whole area, as a setter lays it out: only what the curve of
    the metal asks for is moved. The spots left along the edge are for smaller stones.
    """
    p = field.pitch
    trials = [_lattice(field, a, b, tight * p * np.sqrt(0.75), tight * p, angle)
              for tight in (0.985, 1.0, 1.015) for b in np.arange(6) / 6 for a in np.arange(6) / 6]
    trials = [q[field.read(q)[3] > -0.12 * p] for q in trials]
    who = np.repeat(np.arange(len(trials)), [len(t) for t in trials])
    if not len(who):
        return [np.zeros((0, 2))] if choices > 1 else np.zeros((0, 2))
    every = field.spread(np.vstack(trials), 40, trial=who)
    out = [field.allowed(every[who == k]) for k in range(len(trials))]
    out.sort(key=lambda q: (-len(q), field.evenness(q)))
    return out[:choices] if choices > 1 else out[0]


def grid(field, angle=0.0, choices=1):
    """
    Straight rows and columns, stones level with each other as on a chessboard. The turn, the place and a
    little slack between the columns are chosen so that as many stones as possible fit.
    Returns a list of (stones, cells): cells are all crossings of the lines, also those past the edge, where
    `ends` may put a smaller stone.
    """
    p, c = field.pitch, field.chart
    size = (np.array(field.edge.shape) * c.pitch).max()
    n = int(size / p) + 3
    i, j = (x.ravel() for x in np.meshgrid(np.arange(-n, n + 1), np.arange(-n, n + 1), indexing="ij"))
    lo, hi = c.lo, c.lo + np.array(field.edge.shape) * c.pitch
    found = []
    for turn in np.radians([0, -4, 4, -8, 8]):
        s, k = np.sin(angle + turn), np.cos(angle + turn)
        for wide in (1.015, 1.035, 1.06):
            for a in np.arange(8) / 8:
                for b in np.arange(8) / 8:
                    q = np.stack([(j + a) * p * wide, (i + b) * p * 1.015], 1) @ np.array([[k, s], [-s, k]])
                    near = np.flatnonzero((q > lo).all(1) & (q < hi).all(1))
                    room = field.read(q[near])[3]
                    # a stone counts whole when it fits, and in part when it nearly does: a smaller one goes there
                    worth = np.clip(1 + room / (0.5 * p), 0, 1).sum() * 0.35 + (room > -0.03 * p).sum() - 60 * abs(turn)
                    found.append((worth, len(found), q[near], i[near], j[near], wide))
    found.sort(key=lambda x: (-x[0], x[1]))
    out = []
    for _, _, q, a, b, wide in found[:choices]:
        ok = field.read(q)[3] > -0.75 * p
        q, a, b = q[ok], a[ok], b[ok]
        q = _even_grid(field, q, a, b, wide)
        inside = field.read(q)[3] > -0.02
        out.append((field.allowed(q[inside]), q))
    return out


def _even_grid(field, q, i, j, wide, rounds=120):
    """Make the steps along the rows and the columns equal on the curved metal, keeping the lines smooth."""
    at = {x: k for k, x in enumerate(zip(i.tolist(), j.tolist()))}
    pairs = lambda di, dj: np.array([(k, at[(a + di, b + dj)]) for (a, b), k in at.items() if (a + di, b + dj) in at]).reshape(-1, 2)
    p = field.pitch
    across, up, d1, d2 = pairs(0, 1), pairs(1, 0), pairs(1, 1), pairs(1, -1)
    slant = np.hypot(wide, 1.015) * p
    links = np.vstack([across, up, d1, d2]).astype(int)
    want = np.r_[np.full(len(across), wide * p), np.full(len(up), 1.015 * p), np.full(len(d1) + len(d2), slant)]
    weight = np.r_[np.full(len(across) + len(up), 0.5), np.full(len(d1) + len(d2), 0.15)]
    many = np.maximum(np.bincount(links.ravel(), np.repeat(weight, 2), len(q)), 0.5)
    q = q.copy()
    for r in range(rounds):
        g, a, b, _, _ = field.read(q)
        d = g[links[:, 0]] - g[links[:, 1]]
        l = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
        # the last rounds only see to it that no two seats are too close
        lack = want - l if r < rounds * 2 // 3 else np.maximum(1.003 * p - l, 0)
        push = (np.where(lack > 0, 1.3, 0.7) * weight * lack / l)[:, None] * d
        move = np.stack([np.bincount(links[:, 0], push[:, k], len(q)) - np.bincount(links[:, 1], push[:, k], len(q)) for k in range(3)], 1)
        step = np.stack([(a * move).sum(1), (b * move).sum(1)], 1) / many[:, None]
        far = np.linalg.norm(step, axis=1, keepdims=True)
        q += step * np.minimum(1, 0.1 * p / np.maximum(far, 1e-9)) * 0.6
    return q


def ends(field, cells, reach):
    """
    Smaller stones for the crossings of a grid that are still free: each as close to its crossing as it fits,
    so that rows and columns go on to the edge. cells (n, 2); reach: mm it may move.
    """
    c = field.chart
    spots = np.argwhere(field.room > 0)
    if not len(spots) or not len(cells):
        return np.zeros((0, 2))
    uv = c.lo + spots * c.pitch
    g = field.girdle[spots[:, 0], spots[:, 1]]
    free = np.ones(len(g), bool)
    if field.blocked is not None:
        free[_near(g, *field.blocked)[0]] = False
    out = []
    d, _ = cKDTree(uv[free]).query(cells) if free.any() else (np.full(len(cells), np.inf), None)
    for k in np.argsort(d):
        if d[k] > reach:
            break
        far = np.linalg.norm(uv - cells[k], axis=1)
        far[~free] = np.inf
        m = far.argmin()
        if far[m] <= reach:
            out.append(uv[m])
            free &= np.linalg.norm(g - g[m], axis=1) >= field.pitch
    return np.array(out).reshape(-1, 2)


def _row(field, turn, y, x0, x1):
    p = field.pitch
    x = np.arange(x0, x1 + 0.02, 0.02)
    line = np.stack([x, np.full(len(x), y)], 1) @ turn
    run, count = ndimage.label(field.read(line)[3] > -0.01)
    out = [np.zeros((0, 2))]
    for r in range(1, count + 1):
        q = line[run == r]
        at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(field.at(q), axis=0), axis=1))]
        m = int((at[-1] + 0.03) / (p * 1.003)) + 1
        stops = np.linspace(0, at[-1], m) if m > 1 else [at[-1] / 2]
        out.append(np.stack([np.interp(stops, at, q[:, k]) for k in range(2)], 1))
    return np.vstack(out)


def outline_rows(field, angle=0.0):
    """Rows that run around the area, following its edge, until the middle is full."""
    from skimage.measure import find_contours
    c, p = field.chart, field.pitch
    fixed = np.zeros((0, 2))
    smooth = ndimage.gaussian_filter(field.room, 2)
    level = 0.0
    top = field.room.max()
    while level <= top:
        for line in find_contours(smooth, max(level, 0.01)):
            closed = np.allclose(line[0], line[-1])
            q = c.lo + line * c.pitch
            g = field.at(q)
            at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(g, axis=0), axis=1))]
            if at[-1] < 2 * p:
                continue
            n = int(at[-1] / (p * 1.01)) + (0 if closed else 1)
            best = None
            for shift in np.arange(12) / 12 if closed else (0,):
                stops = (np.arange(n) + shift) * at[-1] / n if closed else np.linspace(0, at[-1], n)
                ring = np.stack([np.interp(stops, at, q[:, k]) for k in range(2)], 1)
                gap = np.inf
                if len(fixed):
                    gap = cKDTree(field.at(fixed)).query(field.at(ring))[0].min()
                if best is None or gap > best[0]:
                    best = (gap, ring)
            fixed = np.vstack([fixed, best[1]])
        level += p * 0.93
    q = field.allowed(field.spread(fixed, 60))
    return _top_up(field, q)


def windows(chart, least=1.0):
    """The openings of an open face: gaps of at least `least` mm2 inside the area. None when there are none."""
    part, count = ndimage.label(~chart.mask)
    if count < 2:
        return None
    size = np.bincount(part.ravel()) * chart.pitch ** 2
    ok = size >= least
    ok[0] = False
    ok[np.unique(np.r_[part[0], part[-1], part[:, 0], part[:, -1]])] = False
    return ok[part] if ok.any() else None


def ring(field, hole):
    """
    One even row around an opening, as close to it as all of its stones allow. Returns points and the
    share of the row that has room for stones of this size.
    """
    from skimage.measure import find_contours
    c, p = field.chart, field.pitch
    far = ndimage.gaussian_filter(ndimage.distance_transform_edt(~hole) * c.pitch, 0.35 / c.pitch)
    best = (0.0, np.zeros((0, 2)))
    for level in field.margin + np.arange(0, 1.01, 0.1):
        rows, fits, length = [], 0.0, 0.0
        for line in find_contours(far, level):
            q = c.lo + line * c.pitch
            if len(q) < 8 or not np.allclose(line[0], line[-1]):
                continue
            g = field.at(q)
            at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(g, axis=0), axis=1))]
            n = int(at[-1] / (p * 1.012))
            if n < 3:
                continue
            fits += (field.read(q)[3] > -0.02).mean() * at[-1]
            length += at[-1]
            tries = []
            for shift in np.arange(10) / 10:
                stops = (np.arange(n) + shift) * at[-1] / n
                x = np.stack([np.interp(stops, at, q[:, k]) for k in range(2)], 1)
                tries.append((int((field.read(x)[3] > -0.02).sum()), -len(tries), x))
            rows.append(max(tries, key=lambda t: t[:2])[2])
        if length and fits / length > best[0] + 0.02:
            best = (fits / length, np.vstack(rows))
    return best[1], best[0]


PATTERNS = {"grid": lambda field, angle=0.0: grid(field, angle)[0][0], "pave": straight, "loose": staggered, "rows": rows, "outline": outline_rows}


class Suitable:
    """Largest stone that the metal carries, for every spot of a chart: what is left under its seat is at least the floor."""

    def __init__(self, chart, metal, sizes, gem, seat, step=0.3):
        from backend.geometry import jewelry
        self.chart, self.sizes, self.step = chart, list(sizes), step
        k = max(1, int(round(step / chart.pitch)))
        self.k = k
        self.shape = (np.array(chart.mask.shape) + k - 1) // k
        at = np.argwhere(chart.mask[::k, ::k])
        self.best = np.full(self.shape, len(self.sizes))        # index into sizes; len(sizes) = none
        left = np.arange(len(at))
        p, n = chart.lift(chart.lo + at * k * chart.pitch)
        for i, d in enumerate(self.sizes):
            if not len(left):
                break
            c = jewelry.check(metal, np.c_[p[left], n[left], np.full(len(left), d), np.zeros(len(left))], gem, seat, neighbours=False, within=seat.floor + 0.05)
            ok = c["left"] >= seat.floor - 0.004
            self.best[tuple(at[left[ok]].T)] = i
            left = left[~ok]
        self.at = at

    def share(self, i):
        """Part of the area that carries size i."""
        return float((self.best[tuple(self.at.T)] <= i).mean()) if len(self.at) else 0.0

    def distance(self, i):
        """mm to the nearest spot that does not carry size i, for every pixel of the chart."""
        ok = self.best <= i
        ok[tuple(np.argwhere(~self.chart.mask[::self.k, ::self.k]).T)] = True   # the edge has its own margin
        if ok.all():
            return np.full(self.chart.mask.shape, 99.0)
        far = (ndimage.distance_transform_edt(ok) - ndimage.distance_transform_edt(~ok)) * self.step
        x = np.stack(np.meshgrid(*[np.arange(s) / self.k for s in self.chart.mask.shape], indexing="ij"))
        return ndimage.map_coordinates(far, x, order=1, mode="nearest") - 0.5 * self.step


def carried(v, areas, sizes, gem, seat, metal, up=(0, 1, 0), enough=0.6):
    """Index of the largest size that the wall carries over most of the areas; None when it carries none of them."""
    share, room = np.zeros(len(sizes)), 0.0
    for f in areas:
        try:
            chart = Chart(v, f, up)
        except ChartError:
            continue
        area = chart.mask.sum() * chart.pitch ** 2
        suit = Suitable(chart, metal, sizes, gem, seat, step=0.5)
        share += area * np.array([suit.share(i) for i in range(len(sizes))])
        room += area
    ok = np.flatnonzero(share >= enough * room) if room else []
    return int(ok[0]) if len(ok) else None


def _snug(field, most=400):
    """
    Stones put one by one into the free spots of a field where others already lie: each as close to
    what is there as possible, so that rows form along the big stones and no spot is wasted.
    """
    c = field.chart
    spots = np.argwhere(field.room > 0)
    if not len(spots):
        return np.zeros((0, 2))
    g = field.girdle[spots[:, 0], spots[:, 1]]
    slack = field.room[spots[:, 0], spots[:, 1]].copy()          # room to the edge, then to the nearest stone
    near = np.full(len(spots), 9.0)
    if field.blocked is not None:
        p, keep = field.blocked
        hit, who = _near(g, p, keep + field.pitch)
        d = np.full(len(g), 9.0)
        np.minimum.at(d, hit, np.linalg.norm(g[hit] - p[who], axis=1) - keep[who])
        near = d
    out = []
    free = near >= 0
    while free.any() and len(out) < most:
        # a corner between two neighbours beats a spot beside one of them
        cost = np.minimum(near, 0.5) + 0.6 * np.minimum(slack, 0.5)
        cost[~free] = np.inf
        k = cost.argmin()
        out.append(k)
        near = np.minimum(near, np.linalg.norm(g - g[k], axis=1) - field.pitch)
        free &= near >= 0
    return c.lo + spots[out] * c.pitch


def cover(v, f, sizes, gem, seat, margin, pattern="pave", angle=0.0, stay=None, up=(0, 1, 0), metal=None):
    """
    Fill the faces f of the mesh without leaving bare metal: stones of the first size in a pattern,
    then smaller ones where those do not fit. margin: metal between a seat and the edge.
    stay: (girdle points, diameters) of stones that keep their place. metal: (fine, coarse) jewelry.Metal, to use
    only sizes that the wall carries. Returns points, normals, diameters, chart, report.
    """
    from backend.geometry import jewelry
    chart = Chart(v, f, up)
    if chart.flipped > 0.02:
        raise ChartError("This area is too strongly curved to be filled in one go. Fill it in parts.")
    chart.tidy(0.35)
    sizes = [sizes[0]] + sorted((x for x in set(sizes[1:]) if x < sizes[0] - 1e-6), reverse=True)
    suit = None
    if metal is not None:
        suit = Suitable(chart, metal[1], sizes, gem, seat)
        if suit.share(0) < 0.2:                                   # the wall is too thin for this design; the check says so
            suit = None
    gp, gd = (np.asarray(stay[0], float).reshape(-1, 3), list(stay[1])) if stay is not None else (np.zeros((0, 3)), [])
    # only stones close to this area matter
    if len(gp):
        near = cKDTree(chart.v).query(gp)[0] < 3
        gp, gd = gp[near], list(np.asarray(gd)[near])
    fields = {}

    shift = 0

    def lay(i, d, full=True):
        """Stones of size i among those in gp, gd."""
        blocked = (gp2, np.array([seat.radius(x) for x in gd2]) + seat.radius(d) + seat.metal) if len(gp2) else None
        field = fields.get(i)
        if field is None:
            field = fields[i] = Field(chart, d, seat.girdle_depth(d, gem), 2 * seat.radius(d) + seat.metal, margin + seat.radius(d), blocked)
            if suit is not None:
                field.limit(suit.distance(i + shift))
        field.blocked = blocked
        if field.room.max() <= 0 or not full:
            return []
        if i:
            if cells is not None:
                open_ = cKDTree(q_all).query(cells)[0] > 0.6 * fields[0].pitch if len(q_all) else np.ones(len(cells), bool)
                return [field.allowed(ends(field, cells[open_], 0.45 * fields[0].pitch))]
            return [field.allowed(_snug(field))]
        if pattern == "grid":
            return grid(field, np.radians(angle), choices=3)
        if pattern == "pave" and len(sizes) > 1:                  # one size alone packs denser when it may shift
            return straight(field, np.radians(angle), choices=4)
        return [PATTERNS["loose" if pattern == "pave" else pattern](field, np.radians(angle))]

    gp2, gd2, best, cells, q_all = gp, gd, None, None, np.zeros((0, 2))
    hole = windows(chart)
    first = None
    if hole is not None:                                          # a frame gets one clean row, in the largest size that goes all round
        for i, d in enumerate(sizes):
            lay(i, d, False)
            q, share = ring(fields[i], hole)
            if len(q) and (first is None or share > first[0] + 0.1):
                first = (share, i, q)
            if share > 0.9:
                break
    if first is not None:
        sizes = sizes[first[1]:]
        fields = {i - first[1]: x for i, x in fields.items() if i >= first[1]}
        shift = first[1]
        starts = [fields[0].allowed(first[2])]
    else:
        shift = 0
        starts = [q for q in lay(0, sizes[0]) if len(q)] or [np.zeros((0, 2))]
    for start in starts:
        start, cells = start if isinstance(start, tuple) else (start, None)
        q_all, d_all, gp2, gd2 = np.zeros((0, 2)), np.zeros(0), gp, gd
        for i, d in enumerate(sizes):
            q = start if i == 0 else (lay(i, d) or [np.zeros((0, 2))])[0]
            if not len(q):
                continue
            p, n = chart.lift(q)
            if suit is not None:                                  # the real check has the last word
                c = jewelry.check(metal[0], np.c_[p, n, np.full(len(q), d), np.zeros(len(q))], gem, seat, neighbours=False, within=seat.floor + 0.05)
                ok = c["left"] >= seat.floor - 0.004
                q, p, n = q[ok], p[ok], n[ok]
            gp2 = np.vstack([gp2, p - n * seat.girdle_depth(d, gem)])
            gd2 = list(gd2) + [d] * len(q)
            q_all, d_all = np.vstack([q_all, q]), np.r_[d_all, np.full(len(q), d)]
        score = (d_all ** 2).sum()
        if best is None or score > best[0]:
            best = (score, q_all, d_all, gp2, gd2)
    _, q_all, d_all, gp2, gd2 = best
    if not len(q_all):
        return np.zeros((0, 3)), np.zeros((0, 3)), d_all, chart, {"bare": 0.0, "covered": 0.0}
    p, n = chart.lift(q_all)
    return p, n, d_all, chart, bare(chart, np.asarray(gp2), np.asarray(gd2), gem, seat, margin)


def bare(chart, girdles, sizes, gem, seat, margin):
    """
    bare: diameter of the largest circle of plain metal inside the rim, in mm.
    covered: part of the area inside the rim that lies less than 0.3 mm from a stone.
    """
    spots = np.argwhere(chart.edge_distance() > margin)[::4]
    if not len(spots) or not len(sizes):
        return {"bare": 0.0, "covered": 0.0}
    e = chart.edge_distance()[spots[:, 0], spots[:, 1]] - margin
    p, n = chart.p[spots[:, 0], spots[:, 1]], chart.n[spots[:, 0], spots[:, 1]]
    r = np.full(len(spots), 99.0)
    for d in np.unique(sizes):
        far = cKDTree(girdles[sizes == d]).query(p - n * seat.girdle_depth(d, gem), workers=-1)[0]
        r = np.minimum(r, far - d / 2)
    return {"bare": float(max(0, 2 * np.minimum(r, e).max())), "covered": float((r < 0.3).mean())}


def fill(v, f, d, gem, seat, margin, pattern="pave", angle=0.0, stay=None, up=(0, 1, 0)):
    """Stones of one size only. Returns points, normals, chart."""
    p, n, _, chart, _ = cover(v, f, [d], gem, seat, margin, pattern, angle, stay, up)
    return p, n, chart


def along(points, closed, near, d, gem, seat, spread_out=True):
    """Stones in a row on a drawn curve. near: shell.Nearest of the object."""
    from backend.geometry.curves import resample
    line = resample(points, closed, 0.02)
    _, face, bary = near.query(line)
    n = near.interpolate(near.n, face, bary)
    p = near.interpolate(near.v, face, bary)
    k = max(1, int(0.3 * d / 0.02))
    n = ndimage.uniform_filter1d(n, 2 * k + 1, axis=0, mode="wrap" if closed else "nearest")
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    g = p - n * seat.girdle_depth(d, gem)
    pitch = 2 * seat.radius(d) + seat.metal
    at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([g, g[:1]]) if closed else g, axis=0), axis=1))]
    total = at[-1]
    if closed:
        at = at[:-1]
    # chords are shorter than the curve, so walk it until the straight distances are right
    for extra in np.arange(0, 0.6, 0.01):
        step = pitch * (1 + extra)
        count = int(total / step) + (0 if closed else 1)
        if count < 1:
            break
        gap = total / count if closed else (total / (count - 1) if spread_out and count > 1 else step)
        stops = np.arange(count) * gap
        k = np.searchsorted(at, stops).clip(0, len(g) - 1)
        if count < 2 or len(cKDTree(g[k]).query_pairs(pitch - TOLERANCE)) == 0:
            return p[k], n[k]
    return p[:1], n[:1]

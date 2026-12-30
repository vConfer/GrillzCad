"""
Automatic tooth segmentation of an upright arch (+Y = biting edge, +Z = front teeth).

1. A curve is fitted along the tooth crowns.
2. Between neighbouring teeth the surface folds inwards on the cheek side, the
   tongue side or the biting edge. The strength of that fold along the curve,
   together with plausible tooth widths, decides where one tooth ends.
3. Every tooth and the gum spread from certain areas over the surface. Folds hold
   them back, so the borders settle in the creases (see creases.py).
4. Thin loose sheets between teeth are scan noise. They can be cut off first.

The result is a starting point: scans vary and every label stays editable.
"""
import heapq
from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import creases, refine, repair, topology

STEP = 0.25                     # mm between samples along the arch
WORK_FACES = 240_000
FINE = 0.35                     # mm, longest edge wanted while analysing
MIN_WIDTH, MAX_WIDTH = 4.0, 14.0


class SegmentationError(ValueError):
    pass


@dataclass
class Tooth:
    label: int
    center: np.ndarray           # middle of the crown
    width: float                 # mm along the arch
    side: int                    # -1 for negative X, +1 for positive X
    position: int                # 1 = next to the midline
    confidence: float            # 0..1, strength of the weaker of its two borders


class Surface:
    """Vertex normals, edges and smoothing for a triangle mesh."""

    def __init__(self, v, f):
        self.v, self.f = np.asarray(v, np.float64), np.asarray(f, np.int64)
        fn = topology.face_normals(self.v, f)
        self.area = np.linalg.norm(fn, axis=1) / 2
        n = np.stack([np.bincount(f.ravel(), np.repeat(fn[:, k], 3), len(v)) for k in range(3)], 1)
        self.n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        e = np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
        e = np.unique(np.sort(e, axis=1), axis=0)
        self.i, self.j = e.T
        self.d = self.v[self.j] - self.v[self.i]
        self.length = np.maximum(np.linalg.norm(self.d, axis=1), 1e-9)
        self.bend = np.einsum("ij,ij->i", self.n[self.j] - self.n[self.i], self.d) / self.length ** 2
        a = sp.coo_matrix((np.ones(2 * len(e)), (np.r_[self.i, self.j], np.r_[self.j, self.i])),
                          shape=(len(v),) * 2).tocsr() + sp.eye(len(v))
        self.average = sp.diags(1 / np.asarray(a.sum(axis=1)).ravel()) @ a

    def per_vertex(self, values, weights=None):
        w = np.ones(len(self.i)) if weights is None else weights
        total = np.bincount(self.i, w, len(self.v)) + np.bincount(self.j, w, len(self.v))
        value = np.bincount(self.i, values * w, len(self.v)) + np.bincount(self.j, values * w, len(self.v))
        return value / np.maximum(total, 1e-9)

    def smooth(self, x, rounds):
        for _ in range(rounds):
            x = self.average @ x
        return x


def work_mesh(v, f, target=WORK_FACES):
    """Largest part of the mesh at a size that is quick to analyse."""
    if len(f) > target:
        part = topology.face_components(f)
        f = f[part == np.bincount(part).argmax()]
        v, f = repair.compact(v, f)
        v, f = refine.decimate(v, f, target)
    v, f = repair.compact(v, f)
    for _ in range(4):                               # coarse meshes: enough points to place a line on
        t = v[f]
        long = np.sqrt(((t - np.roll(t, -1, axis=1)) ** 2).sum(axis=2).max(axis=1)) > FINE
        if not long.any() or len(f) + 3 * long.sum() > 1.5 * target:
            break
        v, f, _ = refine.refine_faces(v, f, long)
    return v, f


def arch_curve(v):
    """Points along the crowns in the XZ plane (every STEP/10 mm or so) with arc length, 0 at the front middle."""
    x, y, z = v.T
    c = np.array([(x.max() + x.min()) / 2, z.min() + 0.45 * np.ptp(z)])
    a, r = np.arctan2(x - c[0], z - c[1]), np.hypot(x - c[0], z - c[1])
    b = np.linspace(-2.45, 2.45, 197)
    q = np.round((a - b[0]) / (b[1] - b[0])).astype(int)
    order = np.argsort(q)
    lo, hi = np.searchsorted(q[order], np.arange(len(b)) - 1), np.searchsorted(q[order], np.arange(len(b)) + 2)
    top, radius = np.full(len(b), -np.inf), np.zeros(len(b))
    for k in range(len(b)):
        m = order[lo[k]:hi[k]]
        if len(m) < 5:
            continue
        top[k] = np.percentile(y[m], 99.5)
        w = np.clip(y[m] - top[k] + 2.5, 0, None)
        radius[k] = (w * r[m]).sum() / max(w.sum(), 1e-9)
    if np.isfinite(top).sum() < 40:
        raise SegmentationError("No dental arch was found in this object.")
    some = np.isfinite(top)
    a = np.stack([radius * np.sin(b), radius * np.cos(b), np.ones(len(b))], 1)
    ok = some & (top - a @ _robust_fit(a[some], top[some], 1.5) > -3.5)      # allows for a tilted scan
    run, _ = ndimage.label(ndimage.binary_closing(ok, iterations=3))
    main = np.bincount(run)[1:].argmax() + 1
    w = (ok & (run == main)).astype(float)
    use = w > 0
    if use.sum() < 30:
        raise SegmentationError("No dental arch was found in this object.")
    if np.median(radius[use]) < 12:
        raise SegmentationError("This object is too small for a dental arch. Mark the teeth by hand instead.")
    for _ in range(6):                                       # robust polynomial fit
        p = np.polynomial.Polynomial.fit(b[use], radius[use], 8, w=np.sqrt(w[use]))
        w = np.where(use, 1 / (1 + (p(b) - radius) ** 2), 0)
    t = np.linspace(b[run == main][0], b[run == main][-1], 3000)
    pts = np.stack([c[0] + p(t) * np.sin(t), c[1] + p(t) * np.cos(t)], 1)
    ext = np.linspace(0.02, 6, 300)[:, None]                 # straight extension over the last teeth
    unit = lambda d: d / np.linalg.norm(d)
    pts = np.vstack([pts[0] + ext[::-1] * unit(pts[0] - pts[40]), pts, pts[-1] + ext * unit(pts[-1] - pts[-41])])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    middle = np.where(np.abs(pts[:, 0] - c[0]) < 8, pts[:, 1], -np.inf).argmax()
    return pts, s - s[middle]


def _robust_fit(a, y, scale):
    """Least squares that ignores outliers, such as the ends of a scan where no teeth stand."""
    w = np.ones(len(y))
    for _ in range(15):
        c = np.linalg.lstsq(a * w[:, None], y * w, rcond=None)[0]
        w = 1 / (1 + ((y - a @ c) / scale) ** 2)
    return c


def _level(v, pts):
    """Rotation that brings the plane through the crown tops level. Scans rarely lie perfectly flat."""
    dist, q = cKDTree(pts).query(v[:, [0, 2]])
    near = dist < 4
    bins = q // 100
    top = np.full(bins.max() + 1, -np.inf)
    np.maximum.at(top, bins[near], v[near, 1])
    k = np.flatnonzero(np.isfinite(top))
    a = np.c_[pts[np.minimum(k * 100 + 50, len(pts) - 1)], np.ones(len(k))]
    c = _robust_fit(a, top[k], 0.8)
    n = np.array([-c[0], 1, -c[1]])
    n /= np.linalg.norm(n)
    if n[1] < np.cos(np.radians(25)):
        return np.eye(3)
    x = np.cross(n, [0, 0, 1.0])
    x /= np.linalg.norm(x)
    return np.stack([x, n, np.cross(x, n)])


def _profiles(surf, pts, s):
    """Fold strength along the arch, crown height, and the arch coordinates of every vertex."""
    v = surf.v
    tangent = np.gradient(pts, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    outward = np.stack([-tangent[:, 1], tangent[:, 0]], 1)
    front = np.abs(s).argmin()
    if outward[front, 1] < 0:
        outward = -outward
    dist, q = cKDTree(pts).query(v[:, [0, 2]])
    off = ((v[:, [0, 2]] - pts[q]) * outward[q]).sum(axis=1)
    bins = np.round((s[q] - s[0]) / STEP).astype(int)
    count = int(round((s[-1] - s[0]) / STEP)) + 1
    near = dist < 4
    floor = v[:, 1].min()
    peak = np.full(count, floor)
    np.maximum.at(peak, bins[near], v[near, 1])
    top = ndimage.gaussian_filter1d(ndimage.percentile_filter(peak, 60, 9), 4)
    depth = top[bins] - v[:, 1]
    # bending along the arch only: a fold between teeth, not the gum line
    along = ((surf.d[:, [0, 2]] * tangent[q][surf.i]).sum(axis=1) / surf.length) ** 2
    fold = np.clip(surf.smooth(surf.per_vertex(-surf.bend, along * surf.length), 2), -0.5, 1.5)

    def profile(m):
        total = np.bincount(bins[m], fold[m], count)
        return ndimage.gaussian_filter1d(total / np.maximum(np.bincount(bins[m], minlength=count), 1), 1.2)

    band = (depth > -1.5) & (depth < 5.5) & (dist < 8)
    cheek, tongue = profile(band & (off > 1)), profile(band & (off < -1))
    edge = profile(band & (np.abs(off) <= 1) & (depth < 3))
    dip = ndimage.gaussian_filter1d(ndimage.maximum_filter1d(peak, 20), 3) - peak
    # A real gap shows on both sides at once; a groove on one molar side does not.
    near_max = lambda x: ndimage.gaussian_filter1d(ndimage.maximum_filter1d(np.maximum(x, 0), 5), 1)
    score = np.maximum(cheek, 0) + np.maximum(tongue, 0) + 0.5 * np.maximum(edge, 0) + 0.15 * np.clip(dip, 0, 3) \
        + 1.5 * np.sqrt(near_max(cheek) * near_max(tongue))
    return dict(score=score, top=top, bins=bins, off=off, depth=depth, dist=dist, s=s[q],
                cheek=cheek, tongue=tongue, dip=dip)


def _tooth_range(top, floor):
    """Longest stretch of the arch where something as tall as a tooth stands."""
    height = top - floor
    ok = height > 0.6 * np.percentile(height, 80)
    run, count = ndimage.label(ndimage.binary_closing(ok, iterations=2))
    if not count:
        raise SegmentationError("No teeth were found in this object.")
    k = np.bincount(run)[1:].argmax() + 1
    where = np.flatnonzero(run == k)
    return where[0], where[-1]


def _boundaries(score, first, last, sensitivity):
    """Dynamic programming: the set of tooth borders with the best total fold strength."""
    need = 0.95 - 0.8 * sensitivity                   # fold strength that justifies a border
    n = last - first + 1
    sc = score[first:last + 1]
    lo, hi = int(MIN_WIDTH / STEP), int(MAX_WIDTH / STEP)
    w = np.arange(hi + 1) * STEP
    cost = 0.10 * np.clip(6.5 - w, 0, None) ** 2 + 0.10 * np.clip(w - 11.5, 0, None) ** 2
    best, prev = np.full(n, -np.inf), np.full(n, -1)
    start_zone = int(6 / STEP)                       # the last tooth may end a little before the range does
    best[:start_zone] = 0.3 * np.minimum(sc[:start_zone], 1) - 0.02 * np.arange(start_zone)
    for k in range(lo, n):
        j = np.arange(max(0, k - hi), k - lo + 1)
        gain = best[j] - cost[k - j]
        m = gain.argmax()
        value = gain[m] + sc[k] - need
        if value > best[k]:
            best[k], prev[k] = value, j[m]
    tail = np.arange(max(0, n - start_zone), n)
    # the closing border needs no fold: undo its price
    final = best[tail] - np.maximum(sc[tail] - need, 0) - np.minimum(sc[tail] - need, 0) \
        + 0.3 * np.minimum(sc[tail], 1) - 0.02 * (n - 1 - tail)
    k = int(tail[final.argmax()])
    cuts = [k]
    while prev[k] >= 0:
        k = int(prev[k])
        cuts.append(k)
    return np.array(cuts[::-1]) + first


def _trim_ends(cuts, p, floor):
    """
    Scans go on behind the last tooth: a lower ridge without a bulging cheek side, and sometimes
    a flap of cheek after it. Drop such a ridge together with everything behind it.
    """
    height = p["top"] - floor
    usual = np.median(height[cuts[0]:cuts[-1]])
    ridge = [height[a:b].mean() < 0.9 * usual and np.percentile(p["cheek"][a:b], 10) > -0.15
             for a, b in zip(cuts[:-1], cuts[1:])]
    n, first, last = len(ridge), 0, len(ridge)
    for k in range(min(3, n // 3)):
        if ridge[k]:
            first = k + 1
        if ridge[n - 1 - k]:
            last = n - 1 - k
    cuts = cuts[first:last + 1].copy()
    # a groove across the last molar can look like its end: go on while the crown stays high
    for end, step in ((0, -1), (-1, 1)):
        inner = cuts[1] if end == 0 else cuts[-2]
        while abs(cuts[end] - inner) * STEP < 10 and 0 < cuts[end] < len(height) - 1 \
                and height[cuts[end] + step] > 0.86 * usual and abs(cuts[end] - inner) * STEP >= 5.5 and len(cuts) > 9:
            cuts[end] += step
    return cuts


def grow(surf, seeds, cost):
    """Every vertex joins the seed (label > 0) that reaches it over the cheapest path."""
    n = len(surf.v)
    w = surf.length * (cost[surf.i] + cost[surf.j]) / 2
    g = sp.coo_matrix((np.r_[w, w], (np.r_[surf.i, surf.j], np.r_[surf.j, surf.i])), shape=(n, n)).tocsr()
    from scipy.sparse.csgraph import dijkstra
    start = np.flatnonzero(seeds)
    _, _, source = dijkstra(g, indices=start, min_only=True, return_predecessors=True)
    return np.where(source >= 0, seeds[np.maximum(source, 0)], 0)


def clean_labels(surf, labels, rounds=6):
    """Shorten jagged borders and give loose islands to their surroundings."""
    count = int(labels.max()) + 1
    one = sp.csr_matrix((np.ones(len(labels)), (np.arange(len(labels)), labels)), shape=(len(labels), count))
    for _ in range(rounds):
        one = surf.average @ one
    labels = np.asarray(one.argmax(axis=1)).ravel()
    for _ in range(3):
        same = labels[surf.i] == labels[surf.j]
        g = sp.coo_matrix((np.ones(same.sum()), (surf.i[same], surf.j[same])), shape=(len(labels),) * 2)
        _, part = sp.csgraph.connected_components(g, directed=False)
        size = np.bincount(part)
        largest = np.zeros(count, int)
        np.maximum.at(largest, labels, size[part])
        loose = (size[part] < largest[labels]) & (size[part] < 0.3 * len(labels))
        if not loose.any():
            break
        seeds = np.where(loose, 0, labels + 1)
        labels = grow(surf, seeds, np.ones(len(labels))) - 1
        labels = np.maximum(labels, 0)
    return labels


def _work(v, f, progress):
    progress(0.05, "Preparing the scan")
    wv, wf = work_mesh(v, f)
    progress(0.3, "Following the arch")
    turn = np.eye(3)
    for _ in range(3):
        level = _level(wv @ turn.T, arch_curve(wv @ turn.T)[0])
        turn = level @ turn
        if level[1, 1] > np.cos(np.radians(0.3)):
            break
    return wv @ turn.T, wf, turn


def _find(surf, sensitivity):
    """Share of every tooth (columns 0..) and of the gum (last column) per vertex, borders and profiles."""
    pts, s = arch_curve(surf.v)
    p = _profiles(surf, pts, s)
    floor = np.percentile(surf.v[:, 1], 2)
    first, last = _tooth_range(p["top"], floor)
    cuts = _trim_ends(_boundaries(p["score"], first, last, sensitivity), p, floor)
    if len(cuts) < 2:
        raise SegmentationError("No borders between teeth were found. Try a higher sensitivity.")
    pos, gum = p["bins"], len(cuts)
    tooth = np.clip(np.searchsorted(cuts, pos, side="right"), 0, gum)            # 1..n between cuts
    tooth[(pos < cuts[0]) | (pos >= cuts[-1])] = 0
    left, right = cuts[np.maximum(tooth - 1, 0)], cuts[np.minimum(tooth, gum - 1)]
    inside = np.minimum(pos - left, right - pos) / np.maximum(right - left, 1)
    crown = (tooth > 0) & (inside > 0.22) & (p["depth"] < 2.8) & (np.abs(p["off"]) < 4.5)
    shelf = (p["depth"] > 6) & (surf.n[:, 1] > 0.7) & (np.abs(p["off"]) > 6)       # palate or ridge beside a tooth
    away = shelf | (p["depth"] > 11.5) | (p["dist"] > 10) | (pos < cuts[0] - 8) | (pos > cuts[-1] + 8)
    seeds = np.where(crown, tooth, np.where(away, gum, 0))
    return creases.borders(surf, seeds, gum, crown), cuts, dict(p, start=s[0])


def _labels(shares):
    """Column with the largest share, the last one (gum) as 0."""
    k = shares.argmax(axis=1) + 1
    return np.where(k == shares.shape[1], 0, k)


def _transfer(surf, shares, v):
    """Labels on the full scan. Shares are interpolated inside the triangles, so borders do not follow their edges."""
    from backend.geometry.shell import closest_on_triangle
    near = cKDTree(surf.v[surf.f].mean(axis=1))
    out = np.zeros(len(v), np.uint8)
    for a in range(0, len(v), 200_000):
        q = v[a:a + 200_000]
        _, k = near.query(q, k=4, workers=-1)
        best, share = np.full(len(q), np.inf), np.zeros((len(q), shares.shape[1]))
        for c in range(4):
            tri = surf.f[k[:, c]]
            bary, d = closest_on_triangle(q, surf.v[tri])
            m = d < best
            best[m] = d[m]
            share[m] = np.einsum("ij,ijk->ik", bary[m], shares[tri[m]])
        out[a:a + 200_000] = _labels(share)
    return out


def _teeth(surf, labels, cuts, p, turn):
    where = p["start"] + cuts * STEP
    split = np.abs(where).argmin() if np.abs(where).min() < 4 else np.searchsorted(where, 0)
    strength = p["score"][cuts]
    teeth = []
    for k in range(1, len(cuts)):
        m = labels == k
        if not m.any():
            continue
        top = m & (p["depth"] < 3)
        side = -1 if k <= split else 1
        teeth.append(Tooth(k, surf.v[top if top.any() else m].mean(axis=0) @ turn, float(where[k] - where[k - 1]), side,
                           int(split - k + 1) if side < 0 else int(k - split),
                           float(np.clip(min(strength[k - 1], strength[k]) / 1.2, 0, 1))))
    return teeth


def _cut_off(v, f, bad):
    """Remove the vertices marked `bad` and close what they leave open."""
    keep = ~bad[f].any(axis=1)
    part = topology.face_components(f[keep])
    size = np.bincount(part)
    keep[np.flatnonzero(keep)[size[part] < 0.01 * size.max()]] = False        # crumbs of the cut
    touched = np.zeros(len(v), bool)
    touched[f[~keep]] = True
    f = f[keep]
    for loop in topology.boundary_loops(f):
        if touched[loop].all():
            v, f = refine.patch(v, f, loop)
    return repair.compact(v, f)


def segment(v, f, sensitivity=0.5, progress=lambda x, m="": None):
    """Labels per vertex (0 = gum, 1.. = teeth from -X round the front to +X) and a list of Tooth."""
    return segment_scan(v, f, sensitivity, False, progress)[2:4]


def segment_scan(v, f, sensitivity=0.5, clean=True, progress=lambda x, m="": None):
    """
    As `segment`, but also cuts off scan noise between the teeth.
    Returns v, f, labels, teeth and the mm² of surface removed (0 = the mesh is unchanged).
    """
    wv, wf, turn = _work(v, f, progress)
    surf, removed = Surface(wv, wf), 0.0
    progress(0.4, "Finding the tooth borders")
    shares, cuts, p = _find(surf, sensitivity)
    if clean:
        bad = creases.flaps(surf, _labels(shares))
        if bad.any():
            progress(0.6, "Removing scan noise between the teeth")
            removed = float(surf.area[bad[surf.f].all(axis=1)].sum())
            q = v @ turn.T
            d, k = cKDTree(surf.v).query(q, workers=-1)
            v, f = _cut_off(v, f, bad[k] & (d < 0.6))
            surf = Surface(*_cut_off(surf.v, surf.f, bad))
            shares, cuts, p = _find(surf, sensitivity)
    progress(0.8, "Transferring to the full scan")
    labels = clean_labels(surf, _labels(shares), 0)                       # loose islands only
    odd = labels != _labels(shares)
    shares[odd] = 0
    shares[odd, labels[odd] - 1] = 1                                      # label 0 is the last column
    return v, f, _transfer(surf, shares, v @ turn.T), _teeth(surf, labels, cuts, p, turn), removed

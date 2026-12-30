"""
Grill shells made in another program, such as Nomad Sculpt: a clean solid, the way up, the side that faces
the teeth, and where one tooth ends and the next begins. No scan is needed.

App convention: +Y = biting edge, +Z = front teeth.
"""
from dataclasses import dataclass

import manifold3d as m3
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from backend.geometry import creases, orient, refine, repair, sdf, segmentation, solid, topology
from backend.geometry.intersections import self_intersections, settle
from backend.geometry.segmentation import STEP, SegmentationError, Surface
from backend.geometry.shell import INNER, RIM

DIRECTIONS = [(np.cos(a), np.sin(a)) for a in np.arange(8) * np.pi / 4]
REACH = 14.0                    # mm, no room for a tooth is wider


class OwnShellError(ValueError):
    pass


# ---- one clean solid ----------------------------------------------------------------------------
def make_solid(v, f, skin=1.2, progress=lambda x, m="": None):
    """
    A closed solid from what a sculpting program saves: doubled points, loose crumbs, pieces that were pushed
    into each other, small holes, or only a skin without thickness, which becomes `skin` mm thick.
    Returns v, f and a list of what was done.
    """
    log = []
    v, f, _ = repair.repair(v, f, 0.0, 0.0, False, None, True)
    if not len(f):
        raise OwnShellError("There is no surface in this object.")
    part = topology.face_components(f)
    area = np.bincount(part, np.linalg.norm(topology.face_normals(v, f), axis=1) / 2)
    crumbs = area < 0.005 * area.max()
    if crumbs.any():
        v, f = repair.compact(v, f[~crumbs[part]])
        log.append(f"{int(crumbs.sum())} loose crumb{'s' if crumbs.sum() > 1 else ''} removed")
    edges = topology.build_edges(f)
    if edges.boundary.size:
        loops = topology.boundary_loops(f)
        around = max((np.linalg.norm(np.diff(v[np.r_[q, q[:1]]], axis=0), axis=1).sum() for q in loops), default=0)
        if around > 25:                                        # the opening of a skin, not a hole in a solid
            v, f = _thicken(v, f, skin, progress)
            log.append(f"it was a skin without thickness and is now {skin:g} mm thick")
        else:
            v, f, _ = repair.repair(v, f, 0.0, 0.0, True, None, True)
            log.append("holes closed")
    parts = topology.face_components(f)
    volume = np.bincount(parts, topology.signed_volumes(v, f))
    tiny = np.abs(volume) < 0.002 * volume.max()               # what thickening left at sharp corners
    if tiny.any() and not tiny.all() and not topology.build_edges(f).boundary.size:
        v, f = repair.compact(v, f[~tiny[parts]])
        parts = topology.face_components(f)
        volume = np.bincount(parts, topology.signed_volumes(v, f))
    if len(volume) > 1 and (volume > 0).sum() > 1 and not topology.build_edges(f).boundary.size:
        try:
            solids = [solid.to_solid(*repair.compact(v, f[parts == k])) for k in np.flatnonzero(volume > 0)]
            whole = m3.Manifold.batch_boolean(solids, m3.OpType.Add)
            holes = [solid.to_solid(*_flip(*repair.compact(v, f[parts == k]))) for k in np.flatnonzero(volume < 0)]
            if holes:
                whole = whole - m3.Manifold.batch_boolean(holes, m3.OpType.Add)
            v, f = solid.from_solid(whole.simplify(1e-4))
            log.append(f"{len(solids)} pieces joined into one solid")
        except solid.NotSolid:
            pass                                               # the remesh below takes care of it
    a = topology.analyze(v, f)
    progress(0.35, "Looking for surfaces that cross")
    crossing = len(self_intersections(np.asarray(v, np.float32), f)) if a["watertight"] else 1
    if 0 < crossing < 2000 and a["watertight"]:
        w, crossing, moved = untangle(v, f)
        if crossing < 60:                                      # the shape is the user's; a rebuild is the last resort
            v, crossing = w, 0
            log.append(f"tiny folds smoothed out, by {moved:.2f} mm at most")
    if crossing or a["nonmanifold_edges"]:
        pitch = 0.1
        while np.prod(np.ptp(v, axis=0) / pitch + 8) > 40e6:
            pitch *= 1.25
        w, g, _ = repair.repair(v, f)
        if topology.build_edges(g).boundary.size:
            raise OwnShellError("The holes in this shell could not be closed. Close it in the program it was made in, or try the Repair tools.")
        v, f = sdf.voxel_remesh(w, g, pitch, lambda x, m="": progress(0.35 + 0.25 * x, "Rebuilding the surface"))
        v, f, _ = repair.repair(v, f, 0.0, 0.005)
        log.append(f"surfaces that crossed each other were rebuilt as one, at {pitch:.2g} mm detail")
    return np.asarray(v, np.float64), f, log


def untangle(v, f, rounds=40):
    """
    Smooth out small folds where triangles cross, leaving everything else where it is.
    Returns the points, how many triangles still cross, and the largest move in mm.
    """
    v0 = np.asarray(v, np.float64)
    v = v0.copy()
    hits = self_intersections(np.asarray(v, np.float32), f)
    if len(hits):
        near = np.zeros(len(v), bool)                          # only the surroundings have to be looked at again
        near[f[hits]] = True
        for _ in range(8):
            near[f[near[f].any(axis=1)]] = True
        used, g = np.unique(f[near[f].all(axis=1)], return_inverse=True)
        g = g.reshape(-1, 3)
        w = v[used]
        e = np.unique(np.sort(np.vstack([g[:, [0, 1]], g[:, [1, 2]], g[:, [2, 0]]]), axis=1), axis=0)
        many = np.bincount(e.ravel(), minlength=len(w))
        rim = np.zeros(len(w), bool)
        b = topology.build_edges(g)
        rim[b.start[b.boundary]] = rim[b.end[b.boundary]] = True
        bad = self_intersections(np.asarray(w, np.float32), g)
        for k in range(rounds):
            if not len(bad):
                break
            move = np.zeros(len(w), bool)
            move[g[bad]] = True
            for _ in range(1 + k // 10):
                move[g[move[g].any(axis=1)]] = True
            move &= ~rim
            mean = np.stack([np.bincount(e[:, 0], w[e[:, 1], i], len(w)) + np.bincount(e[:, 1], w[e[:, 0], i], len(w)) for i in range(3)], 1) / many[:, None]
            w[move] += 0.5 * (mean - w)[move]
            bad = self_intersections(np.asarray(w, np.float32), g)
        v[used] = w
    w, left = settle(np.asarray(v, np.float32), f)
    return np.asarray(w, np.float64), left, float(np.linalg.norm(w - v0, axis=1).max())


def _flip(v, f):
    return v, f[:, ::-1]


def _thicken(v, f, skin, progress):
    """A skin gets its thickness on the inside, so that the look stays."""
    from backend.geometry.offsets import solidify
    return solidify(v, f, skin, "inside", min(0.15, skin / 4), progress)


# ---- which way up, and the inside ---------------------------------------------------------------
@dataclass
class Room:
    """Voxels where teeth go: metal above them and all around, open below."""
    lo: np.ndarray
    pitch: float
    mask: np.ndarray

    @property
    def volume(self):
        return float(self.mask.sum() * self.pitch ** 3)

    def at(self, p):
        i = np.round((p - self.lo) / self.pitch).astype(int)
        ok = ((i >= 0) & (i < self.mask.shape)).all(axis=1)
        out = np.zeros(len(p), bool)
        out[ok] = self.mask[tuple(i[ok].T)]
        return out


def room_for_teeth(v, f, pitch=0.4):
    """The space for the teeth, with +Y as the biting edge."""
    pitch = max(pitch, float(np.ptp(v, axis=0).max()) / 220)
    lo = v.min(axis=0) - 2 * pitch
    shape = tuple(np.ceil((v.max(axis=0) - lo) / pitch).astype(int) + 3)
    metal = sdf.inside_mask(v, f, lo, pitch, shape).reshape(shape)
    metal |= _surface_voxels(v, f, lo, pitch, shape)            # thin walls may slip between the nodes
    above = np.flip(np.maximum.accumulate(np.flip(metal, 1), axis=1), 1)
    free = above & ~metal
    walls = np.zeros(shape, np.uint8)
    for dx, dz in DIRECTIONS:
        seen = np.zeros(shape, bool)
        for k in range(1, int(REACH / pitch) + 1):
            sx, sz = int(round(dx * k)), int(round(dz * k))
            seen |= _shifted(metal, sx, sz)
        walls += seen
    room = free & ((walls >= 6) | _behind(metal, above, free))
    room = ndimage.binary_opening(room, iterations=1)
    part, count = ndimage.label(room)
    if count:                                                  # pockets of a surface pattern are no room for teeth
        size = np.bincount(part.ravel()) * pitch ** 3
        size[0] = 0
        room = (size > max(3.0, 0.02 * size.max()))[part]
    return Room(lo, pitch, room)


def _behind(metal, above, free):
    """
    Voxels behind a wall: on the way to the nearest edge of the shadow, seen from above, lies metal. That holds for
    the back of a long front, also where the wall on the tongue side is short, but not under a bulge of the outside.
    """
    shadow = above.any(axis=1)
    _, (ex, ez) = ndimage.distance_transform_edt(np.pad(shadow, 1), return_indices=True)
    ex, ez = ex[1:-1, 1:-1] - 1, ez[1:-1, 1:-1] - 1
    i, j, k = np.nonzero(free)
    dx, dz = ex[i, k] - i, ez[i, k] - k
    steps = np.maximum(np.abs(dx), np.abs(dz))
    hit = np.zeros(len(i), bool)
    for t in range(1, int(steps.max(initial=0)) + 1):
        go = np.flatnonzero((t < steps) & ~hit)
        if not len(go):
            break
        x = i[go] + np.round(dx[go] * t / steps[go]).astype(int)
        z = k[go] + np.round(dz[go] * t / steps[go]).astype(int)
        hit[go] = metal[x, j[go], z]
    out = np.zeros_like(free)
    out[i[hit], j[hit], k[hit]] = True
    return out


def _shifted(a, sx, sz):
    """What lies sx, sz further, for every voxel."""
    out = np.zeros_like(a)
    nx, _, nz = a.shape
    if abs(sx) >= nx or abs(sz) >= nz:
        return out
    out[max(0, -sx):nx - max(0, sx), :, max(0, -sz):nz - max(0, sz)] = a[max(0, sx):nx + min(0, sx), :, max(0, sz):nz + min(0, sz)]
    return out


def _surface_voxels(v, f, lo, pitch, shape):
    p = np.vstack([v, v[f].mean(axis=1), (v[f] + v[f[:, [1, 2, 0]]]).reshape(-1, 3) / 2])
    i = np.clip(np.round((p - lo) / pitch).astype(int), 0, np.array(shape) - 1)
    out = np.zeros(shape, bool)
    out[tuple(i.T)] = True
    return out


def way_up(v, f):
    """
    Rotation that turns the shell with its biting edge up and its front forward. The room for the teeth decides
    what is up: only from the gum side can one look into it.
    """
    base = orient.auto_orient(v, f)
    c = v.mean(axis=0)
    now = room_for_teeth(v - c, f, 0.6).volume
    best = None
    axes = np.eye(3)
    for k in range(3):
        for sign in (1, -1):
            up = axes[k] * sign
            side = axes[(k + 1) % 3]
            r = np.stack([side, up, np.cross(side, up)]) @ base
            size = room_for_teeth((v - c) @ r.T, f, 0.6).volume
            if best is None or size > best[0]:
                best = (size, r)
    r = best[1]
    p = (v - c) @ r.T
    # the front is where the arch bows out: the middle of its box lies behind the middle of its metal
    flat = p[:, [0, 2]]
    a = orient._min_area_rotation(flat)
    q = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])
    options = []
    for turn in range(4):
        t = turn * np.pi / 2
        z = np.array([[np.cos(t), 0, np.sin(t)], [0, 1, 0], [-np.sin(t), 0, np.cos(t)]]) @ q
        options.append((_bow(p @ z.T), -turn, z))
    bow, _, z = max(options, key=lambda x: x[:2])
    # it stands well already, unless it makes a far better arch the other way
    if now > 0.5 * best[0] and _bow(v) > max(-1, bow - 4):
        return np.eye(3), now
    return z @ r, best[0]


def _bow(p):
    """How far the middle of the arch stands in front of its ends, when +Z is the front; mm."""
    x, z = p[:, 0], p[:, 2]
    c, w = (x.max() + x.min()) / 2, np.ptp(x)
    middle = np.abs(x - c) < 0.12 * w
    ends = np.abs(x - c) > 0.4 * w
    if not middle.any() or not ends.any():
        return -np.inf
    # the ends have to be of the same size on both sides, or this is the arch seen from the side
    return float(np.median(z[middle]) - np.median(z[ends]) - 0.6 * abs(np.median(z[ends & (x > c)]) - np.median(z[ends & (x < c)])))


def label_inside(v, f, room):
    """Vertex labels: INNER on the side that faces the teeth, RIM next to it, 0 elsewhere."""
    surf = Surface(v, f)
    grown = Room(room.lo, room.pitch, ndimage.binary_dilation(room.mask, iterations=1))
    n = surf.smooth(surf.n, 2)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    votes = np.mean([grown.at(v + h * n) for h in (0.3, 0.7, 1.1)], axis=0)
    rounds = int(np.clip((0.4 / np.median(surf.length)) ** 2, 2, 30))
    inner = surf.smooth(votes, rounds) > 0.5
    labels = np.zeros(len(v), np.int64)
    if not inner.any():
        return labels
    keep = _islands(f, inner, 4.0, v)                          # small spots on either side are mistakes
    keep = ~_islands(f, ~keep, 4.0, v)
    labels[keep] = INNER
    if keep.any() and not keep.all():
        d = cKDTree(v[keep]).query(v, distance_upper_bound=0.35, workers=-1)[0]
        labels[~keep & np.isfinite(d)] = RIM
    return labels


def _islands(f, mask, least, v):
    """The mask without its pieces smaller than `least` mm2."""
    sel = np.flatnonzero(mask[f].all(axis=1))
    out = np.zeros(len(mask), bool)
    if not len(sel):
        return out
    part = topology.face_components(f[sel])
    area = np.bincount(part, np.linalg.norm(topology.face_normals(v, f[sel]), axis=1) / 2)
    out[f[sel[(area >= least)[part]]]] = True
    return out


# ---- the teeth ----------------------------------------------------------------------------------
def arch_line(p):
    """Points along the arch in the XZ plane every 0.02 mm or so, their arc length (0 in front) and the ends of the metal."""
    q = p[:, [0, 2]]
    middle = np.median(q, axis=0)
    # a circle through the metal: its centre is where the angles are measured
    c, w = np.array([middle[0], q[:, 1].min()]), np.ones(len(q))
    for _ in range(20):
        a = np.c_[2 * q, np.ones(len(q))]
        s = np.linalg.lstsq(a * w[:, None], (q ** 2).sum(axis=1) * w, rcond=None)[0]
        c, r = s[:2], np.sqrt(max(s[2] + (s[:2] ** 2).sum(), 1))
        w = 1 / (1 + ((np.linalg.norm(q - c, axis=1) - r) / 2) ** 2)
    if c[1] > middle[1] or not 10 < r < 80 or np.ptp(q[:, 0]) < 28:   # a few teeth say little about the arch
        c, r = np.array([(q[:, 0].min() + q[:, 0].max()) / 2, middle[1] - 30]), 30
    d = q - c
    a, far = np.arctan2(d[:, 0], d[:, 1]), np.linalg.norm(d, axis=1)
    lo, hi = np.percentile(a, [0.2, 99.8])
    b = np.linspace(lo, hi, max(12, int((hi - lo) * r / 0.8)))
    k = np.clip(np.round((a - lo) / (b[1] - b[0])).astype(int), 0, len(b) - 1)
    order = np.argsort(k)
    cut = np.searchsorted(k[order], np.arange(len(b) + 1))
    radius = np.array([np.mean(np.percentile(far[order[i:j]], [5, 95])) if j - i > 3 else np.nan for i, j in zip(cut[:-1], cut[1:])])
    ok = np.isfinite(radius)
    if ok.sum() < 8:
        raise SegmentationError("No row of teeth was found in this shell.")
    line = np.polynomial.Polynomial.fit(b[ok], radius[ok], min(6, ok.sum() // 3))
    t = np.linspace(lo, hi, 3000)
    pts = c + line(t)[:, None] * np.stack([np.sin(t), np.cos(t)], 1)
    ext = np.linspace(0.02, 5, 250)[:, None]
    unit = lambda x: x / np.linalg.norm(x)
    pts = np.vstack([pts[0] + ext[::-1] * unit(pts[0] - pts[60]), pts, pts[-1] + ext * unit(pts[-1] - pts[-61])])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    return pts, s - np.interp(0, pts[:, 0], s)


def grooves(surf, front, pts, s):
    """How clearly one tooth ends at every step along the arch: folds, waists of the front and dips of the biting edge."""
    p = segmentation._profiles(surf, pts, s)
    count, bins = len(p["score"]), p["bins"]
    off = np.full((count, 5), -np.inf)
    height = p["depth"]
    for k in range(5):                                          # how far the front stands out, at five heights
        m = front & (height >= 0.5 + 1.4 * k) & (height < 1.9 + 1.4 * k)
        np.maximum.at(off[:, k], bins[m], p["off"][m])
    waist = np.zeros(count)
    for k in range(5):
        x = off[:, k]
        ok = np.isfinite(x)
        if ok.sum() < 20:
            continue
        x = ndimage.gaussian_filter1d(np.interp(np.arange(count), np.flatnonzero(ok), x[ok]), 1.0)
        # depth of a valley between its two neighbouring hills, no more than a tooth away
        reach = int(6 / STEP)
        left = np.array([x[max(0, i - reach):i + 1].max() for i in range(count)])
        right = np.array([x[i:i + reach + 1].max() for i in range(count)])
        waist += np.clip(np.minimum(left, right) - x, 0, 0.8) / 5
    fold = np.maximum(p["cheek"], 0)
    score = 1.2 * fold + 2.0 * waist + 0.4 * np.clip(p["dip"], 0, 1.5) + 0.3 * np.maximum(p["tongue"], 0)
    # a border is where all of them peak together, so flat stretches do not count
    base = ndimage.minimum_filter1d(ndimage.gaussian_filter1d(score, 1), int(4 / STEP))
    return np.maximum(score - base, 0), p


def split_teeth(v, f, labels, count=None, progress=lambda x, m="": None):
    """
    Teeth on an upright shell. count: how many there are, when known. Returns the guide (v, f, labels per vertex),
    a small copy of the outside where every tooth has its number, and the positions of the borders along the arch.
    """
    outside = f[(labels[f] != INNER).all(axis=1)]
    if len(outside) < 50:
        raise SegmentationError("This shell has no outside to look at.")
    gv, gf = repair.compact(v, outside)
    gv, gf = _lighter(gv, gf)
    surf = Surface(gv, gf)
    pts, s = arch_line(v)
    dist, q = cKDTree(pts).query(gv[:, [0, 2]])
    way = np.gradient(pts, axis=0)
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    out = np.stack([-way[:, 1], way[:, 0]], 1)
    if out[np.abs(s).argmin(), 1] < 0:
        out = -out
    front = (surf.n[:, [0, 2]] * out[q]).sum(axis=1) > 0.2
    progress(0.5, "Looking for the grooves between the teeth")
    score, p = grooves(surf, front, pts, s)
    used = np.bincount(p["bins"][front], minlength=len(score)) > 0
    first, last = np.flatnonzero(used)[[0, -1]]
    cuts = _cuts(score, first, last, count)
    tooth = np.clip(np.searchsorted(cuts[1:-1], p["bins"], side="right") + 1, 1, len(cuts) - 1)
    if len(cuts) > 2:                                           # the borders settle in the grooves
        a, b = cuts[tooth - 1], cuts[tooth]
        deep = np.minimum(p["bins"] - a, b - p["bins"]) / np.maximum(b - a, 1)
        sure = (deep > 0.2) | (p["bins"] <= cuts[0]) | (p["bins"] >= cuts[-1])
        shares = creases.borders(surf, np.where(sure, tooth, 0), len(cuts) - 1, sure)
        tooth = shares.argmax(axis=1) + 1
    return gv, gf, tooth.astype(np.uint8), (s[0] + cuts * STEP)


def _lighter(v, f, most=60_000):
    if len(f) <= most:
        return v, f
    return repair.compact(*refine.decimate(v, f, most))


def _cuts(score, first, last, count):
    """Borders in steps along the arch, the two ends included."""
    length = (last - first) * STEP
    if count is not None:
        if count == 1:
            return np.array([first, last])
        return _best_cuts(score, first, last, count)[1]
    best = None
    for n in range(max(1, int(length / 13)), max(2, int(length / 4.5)) + 1):
        value, cuts = _best_cuts(score, first, last, n) if n > 1 else (0.0, np.array([first, last]))
        if best is None or value > best[0] + 1e-9:
            best = (value, cuts)
    return best[1]


def _best_cuts(score, first, last, n):
    """n teeth between first and last with the clearest borders and believable widths."""
    size = last - first + 1
    sc = score[first:last + 1]
    w = np.arange(size) * STEP
    cost = 0.06 * np.clip(6.0 - w, 0, None) ** 2 + 0.05 * np.clip(w - 10.0, 0, None) ** 2
    need = 0.95                                                 # real borders score 2 and more, bumps on a tooth about 0.5
    value = np.where(w >= 2.5, -cost, -np.inf)                 # one tooth from the start to here
    back = []
    for k in range(1, n):
        table = np.full(size, -np.inf)
        prev = np.zeros(size, int)
        for e in range(size):
            j = np.arange(0, max(0, e - int(2.5 / STEP)) + 1)
            total = value[j] + sc[j] - need - cost[e - j]
            m = total.argmax()
            table[e], prev[e] = total[m], j[m]
        value = table
        back.append(prev)
    cuts, e = [last], size - 1
    for prev in reversed(back):
        e = prev[e]
        cuts.append(first + e)
    cuts.append(first)
    return float(value[size - 1]), np.array(cuts[::-1])


def _room_to_grow(v, f, by):
    """
    Share of `by` that every point can move out before it meets the metal on the other side of a groove:
    the radius of the largest ball that touches the point from outside and holds no other metal.
    """
    from scipy.spatial import cKDTree
    surf = Surface(v, f)
    n = surf.smooth(surf.n, 4)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    reach = max(by / 0.6, 0.3)
    _, some = np.unique((v / 0.15).astype(int), axis=0, return_index=True)
    tree, ball = cKDTree(v[some]), np.full(len(v), 9.0)
    for at in np.array_split(np.arange(len(v)), max(1, len(v) // 20_000)):
        near = cKDTree(v[at]).sparse_distance_matrix(tree, 2 * reach, output_type="coo_matrix")
        d = v[some][near.col] - v[at][near.row]
        up = np.einsum("ij,ij->i", d, n[at][near.row])
        ok = (near.data > 0.2) & (up > 0.02)
        np.minimum.at(ball, at[near.row[ok]], near.data[ok] ** 2 / (2 * up[ok]))
    for _ in range(int(np.clip(0.3 / np.median(surf.length), 1, 6))):   # so that evening out does not undo it in the groove itself
        low = ball.copy()
        np.minimum.at(low, surf.i, ball[surf.j])
        np.minimum.at(low, surf.j, ball[surf.i])
        ball = low
    return np.clip(surf.smooth(np.clip((ball - 0.15) / (reach - 0.15), 0, 1), 8), 0, 1)


def thicker(v, f, labels, by, step=0.05, progress=lambda x, m="": None):
    """
    Let the outside grow by `by` mm. The side that faces the teeth stays exactly where it is, and the growth
    fades out towards the open edge. Goes in small steps, so that grooves close gently instead of folding.
    v stands the right way up. Returns the points and how many triangles cross each other.
    """
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra
    v = np.asarray(v, np.float64).copy()
    inner = labels == INNER
    if not inner.any() or inner.all():
        raise OwnShellError("The side that faces the teeth is not known on this shell.")
    e = np.unique(np.sort(np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1), axis=0)
    long = np.maximum(np.linalg.norm(v[e[:, 0]] - v[e[:, 1]], axis=1), 1e-6)
    far = dijkstra(csr_matrix((long, (e[:, 0], e[:, 1])), (len(v), len(v))), directed=False, indices=np.flatnonzero(inner), min_only=True, limit=3.0)
    x = np.clip((far - 0.1) / 1.4, 0, 1)
    fade = x * x * (3 - 2 * x)
    surf = Surface(v, f)
    down = surf.smooth(surf.n, 4)                              # nothing grows towards the gum: not the open edge, nor the ceiling of a side opening
    down = down[:, 1] / np.maximum(np.linalg.norm(down, axis=1), 1e-9)
    wide = int(np.clip((0.6 / np.median(surf.length)) ** 2, 2, 60))
    grow = fade * surf.smooth(np.clip((down + 0.85) / 0.35, 0, 1), wide) * _room_to_grow(v, f, by)
    n_steps = max(1, int(np.ceil(by / step)))
    for k in range(n_steps):
        progress(k / n_steps, "Growing the outside")
        surf = Surface(v, f)
        n = surf.smooth(surf.n, 4)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        v += n * (grow * by / n_steps)[:, None]
        # where a groove closes, its triangles crowd together; even them out along the surface
        mean = np.stack([np.bincount(e[:, 0], v[e[:, 1], i], len(v)) + np.bincount(e[:, 1], v[e[:, 0], i], len(v)) for i in range(3)], 1) \
            / np.bincount(e.ravel(), minlength=len(v))[:, None]
        slide = mean - v
        slide -= n * np.einsum("ij,ij->i", slide, n)[:, None]
        v += 0.3 * grow[:, None] * slide
    w, left, _ = untangle(v, f)
    w[inner] = v[inner]
    return w, left

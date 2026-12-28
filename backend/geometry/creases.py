"""
Gum lines and tooth borders as creases of the surface.

The gum meets a tooth in a fold. The fold is sharp across the line and often bulges
along it, so the mean bending says little: what counts is the hollowest direction at
each point. `borders` lets a value spread from sure areas over the surface, as heat
would, and folds slow it down in proportion to their depth. Where two values meet is a
line that settles in the fold, bridges places without one, and has no steps.
"""
import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import splu
from scipy.spatial import cKDTree

HOLLOW_FROM = 0.04              # 1/mm; flatter than this is noise
STRENGTH = 12.0
EVEN = 0.4                      # mm; bends of the line smaller than this are evened out
THIN = 1.05                     # mm; teeth are only this thin right at the biting edge
RIM = 1.5                       # mm below the biting edge where thin parts are normal


def hollow(surf, blur=0.4):
    """Depth of the fold at every vertex (1/mm, 0 where it is flat or bulges) and the direction across it."""
    v, count = surf.v, len(surf.v)
    rounds = int(np.clip(round((blur / np.median(surf.length)) ** 2), 1, 12))
    n = surf.smooth(surf.n, rounds)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    a = np.cross(n, np.where(np.abs(n[:, :1]) < 0.7, [[1.0, 0, 0]], [[0, 1.0, 0]]))
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = np.cross(n, a)
    bend = np.einsum("ij,ij->i", n[surf.j] - n[surf.i], surf.d) / surf.length ** 2
    lhs, rhs = np.zeros((count, 3, 3)), np.zeros((count, 3))
    for at in (surf.i, surf.j):                             # least squares for the bending in every direction
        x = np.einsum("ij,ij->i", surf.d, a[at]) / surf.length
        y = np.einsum("ij,ij->i", surf.d, b[at]) / surf.length
        q = (x * x, 2 * x * y, y * y)
        for r in range(3):
            rhs[:, r] += np.bincount(at, surf.length * bend * q[r], count)
            for c in range(3):
                lhs[:, r, c] += np.bincount(at, surf.length * q[r] * q[c], count)
    s = np.linalg.solve(lhs + np.eye(3) * 1e-4, rhs[:, :, None])[:, :, 0]
    outer = lambda p, q: p[:, :, None] * q[:, None, :]
    t = s[:, 0, None, None] * outer(a, a) + s[:, 1, None, None] * (outer(a, b) + outer(b, a)) \
        + s[:, 2, None, None] * outer(b, b)
    w, e = np.linalg.eigh(surf.smooth(t.reshape(count, 9), rounds).reshape(count, 3, 3))
    return np.maximum(-w[:, 0], 0), e[:, :, 0]


class Spread:
    """Shares of every seed label at every vertex; they add up to 1."""

    def __init__(self, surf, strength=STRENGTH):
        depth, across = hollow(surf)
        unit = surf.d / surf.length[:, None]
        cost = sum(np.maximum(depth[at] - HOLLOW_FROM, 0) * np.einsum("ij,ij->i", unit, across[at]) ** 2 / 2
                   for at in (surf.i, surf.j))
        # past the first factor's limit the second still tells the bottom of a sharp fold from its flanks
        usual = np.median(surf.length)
        w = np.maximum(np.exp(-strength * cost), 1e-4) / (1 + cost) ** 4 * np.clip(usual / surf.length, 0.1, 10)
        n = len(surf.v)
        g = sp.coo_matrix((np.r_[w, w], (np.r_[surf.i, surf.j], np.r_[surf.j, surf.i])), shape=(n, n)).tocsr()
        self.matrix = (sp.diags(np.asarray(g.sum(axis=1)).ravel() + 1e-9) - g).tocsr()

    def solve(self, seeds, count):
        """seeds: 0 = open, 1..count = label."""
        free, fixed = np.flatnonzero(seeds == 0), np.flatnonzero(seeds)
        out = np.zeros((len(seeds), count))
        out[fixed, seeds[fixed] - 1] = 1
        if len(free):
            a = self.matrix[free]
            solver = splu(a[:, free].tocsc(), permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0,
                          options=dict(SymmetricMode=True))
            out[free] = solver.solve(-(a[:, fixed] @ out[fixed]))
        return out


def border_distance(surf, labels):
    cross = labels[surf.i] != labels[surf.j]
    if not cross.any():
        return np.full(len(surf.v), np.inf)
    middle = (surf.v[surf.i[cross]] + surf.v[surf.j[cross]]) / 2
    return cKDTree(middle).query(surf.v, workers=-1)[0]


def borders(surf, seeds, count, crowns):
    """
    Shares of the labels 1..count. The first answer leans away from the larger area, so it is
    repeated with everything fixed that is clear by then: only a band around the border stays open.
    """
    spread = Spread(surf)
    shares = spread.solve(seeds, count)
    for band in (3.0, 2.0, 1.2):
        labels = shares.argmax(axis=1) + 1
        far = border_distance(surf, labels)
        sure = (far > band) | (crowns & (labels == seeds) & (far > 0.8))
        shares = spread.solve(np.where(sure, labels, 0), count)
    # a sharp fold is one mesh width wide; the line may hop from one of its sides to the other
    return surf.smooth(shares, int(np.clip(round(1.5 * (EVEN / np.median(surf.length)) ** 2), 1, 20)))


def flaps(surf, labels, collar=0.35):
    """
    Thin sheets with a free edge that stand between teeth, such as strings of saliva that the
    scanner closed to a skin. Returns a mask over the vertices, `collar` mm wider than the sheet.

    A tooth has both of its sides close together only at the biting edge. A film that joins two
    teeth is thin as well, but there one cannot walk round an edge from one side to the other.
    """
    v, n = surf.v, surf.n
    none = np.zeros(len(v), bool)
    at = np.flatnonzero(labels > 0)
    if not len(at):
        return none
    tree = cKDTree(v)
    opposite = np.full(len(v), -1)
    gap = max(0.2, 0.9 * float(np.median(surf.length)))
    for h in np.arange(THIN, 0.1, -0.1):
        d, k = tree.query(v[at] - h * n[at], workers=-1)
        ok = (d < gap) & (np.einsum("ij,ij->i", n[at], n[k]) < -0.3)
        opposite[at[ok]] = k[ok]
    top = np.zeros(int(labels.max()) + 1)
    np.maximum.at(top, labels, v[:, 1] - v[:, 1].min())
    thin = opposite >= 0
    thin[opposite[thin]] = True
    thin &= top[labels] - (v[:, 1] - v[:, 1].min()) > RIM
    thin = surf.smooth(thin.astype(float), 1) > 0.3         # close pinholes
    same = thin[surf.i] & thin[surf.j]
    g = sp.coo_matrix((np.ones(same.sum()), (surf.i[same], surf.j[same])), shape=(len(v),) * 2)
    _, part = sp.csgraph.connected_components(g, directed=False)
    pair = np.flatnonzero(thin & (opposite >= 0))
    round_edge = np.bincount(part[pair], part[pair] == part[opposite[pair]], part.max() + 1)
    pairs = np.bincount(part[pair], minlength=part.max() + 1)
    area = np.bincount(part[surf.f[:, 0]], surf.area * thin[surf.f[:, 0]], part.max() + 1)
    bad = (area > 2.0) & (round_edge > 0.5 * pairs) & (pairs > 0)
    found = bad[part] & thin
    if not found.any():
        return none
    return found | (cKDTree(v[found]).query(v, distance_upper_bound=collar)[0] < np.inf) & (labels > 0)


def even_out(points, links, mm=0.3):
    """Even out a row of points (an index pair per link) over about `mm`; steps of the mesh disappear."""
    if not len(links):
        return points
    n = len(points)
    a = sp.coo_matrix((np.ones(2 * len(links)), (np.r_[links[:, 0], links[:, 1]], np.r_[links[:, 1], links[:, 0]])),
                      shape=(n, n)).tocsr()
    a.data[:] = 1
    degree = np.asarray(a.sum(axis=1)).ravel()
    step = np.median(np.linalg.norm(points[links[:, 0]] - points[links[:, 1]], axis=1))
    rounds = int(np.clip(1.5 * (mm / max(step, 1e-6)) ** 2, 1, 60))
    average = sp.diags(1 / (degree + 1)) @ (a + sp.eye(n))
    # each smoothing round is followed by a small step back, so that arcs do not shrink
    for _ in range(rounds):
        points = points + 0.6 * (average @ points - points)
        points = points - 0.62 * (average @ points - points)
    return points

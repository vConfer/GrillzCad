"""Edge topology and mesh diagnostics. Everything is vectorised for million-triangle scans."""
from dataclasses import dataclass

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


def face_normals(v, f):
    """Unnormalised normals (length = 2 x area), in float64."""
    t = v[f].astype(np.float64)
    return np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])


def area(v, f):
    return float(np.linalg.norm(face_normals(v, f), axis=1).sum() / 2)


def signed_volumes(v, f):
    """Signed tetrahedron volume per face. The sum is the solid volume when the mesh is closed."""
    if not len(f):
        return np.zeros(0)
    t = v[f].astype(np.float64) - v[f[0, 0]].astype(np.float64)
    return np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])) / 6


def volume(v, f):
    return float(signed_volumes(v, f).sum())


@dataclass
class Edges:
    """Half-edges 3*face+k run from corner k to corner k+1 of a face."""
    start: np.ndarray       # vertex per half-edge
    end: np.ndarray
    unique_id: np.ndarray   # undirected edge id per half-edge
    count: np.ndarray       # faces per undirected edge

    @property
    def boundary(self):
        return np.flatnonzero(self.count[self.unique_id] == 1)

    def pairs(self):
        """Half-edge pairs across every edge shared by exactly two faces."""
        order = np.argsort(self.unique_id, kind="stable")
        order = order[self.count[self.unique_id[order]] == 2]
        return order[0::2], order[1::2]


def build_edges(f):
    start = f.reshape(-1).astype(np.int64)
    end = np.roll(f, -1, axis=1).reshape(-1).astype(np.int64)
    n = int(f.max()) + 1 if len(f) else 1
    key = np.minimum(start, end) * n + np.maximum(start, end)
    _, uid, count = np.unique(key, return_inverse=True, return_counts=True)
    return Edges(start, end, uid.reshape(-1), count)


def face_components(f, edges=None):
    """Component label per face; faces are connected when they share an edge."""
    edges = edges or build_edges(f)
    n = len(f)
    face = np.arange(3 * n) // 3
    m = coo_matrix((np.ones(3 * n, np.int8), (face, n + edges.unique_id)),
                   shape=(n + len(edges.count),) * 2)
    _, lab = connected_components(m, directed=False)
    return np.unique(lab[:n], return_inverse=True)[1].reshape(-1)


def nonmanifold_vertices(f, edges):
    """Vertices where separate fans of faces touch at a single point."""
    a, b = edges.pairs()
    nxt = lambda h: h - h % 3 + (h + 1) % 3
    same = edges.start[a] == edges.start[b]
    rows = np.concatenate([a, nxt(a)])
    cols = np.concatenate([np.where(same, b, nxt(b)), np.where(same, nxt(b), b)])
    n = 3 * len(f)
    _, fan = connected_components(coo_matrix((np.ones(len(rows), np.int8), (rows, cols)), shape=(n, n)),
                                  directed=False)
    _, first = np.unique(fan, return_index=True)
    corners = f.reshape(-1)
    fans = np.bincount(corners[first], minlength=int(corners.max()) + 1)
    # vertices on non-manifold edges are reported by the edge check
    bad_edge = edges.count[edges.unique_id] > 2
    fans[edges.start[bad_edge]] = 0
    fans[edges.end[bad_edge]] = 0
    return np.flatnonzero(fans > 1)


def boundary_loops(f, edges=None):
    """Hole outlines as vertex index arrays, wound so that a filling face matches its neighbours."""
    edges = edges or build_edges(f)
    he = edges.boundary
    following = {}
    for s, e in zip(edges.end[he].tolist(), edges.start[he].tolist()):  # reversed direction
        following.setdefault(s, []).append(e)
    loops = []
    while following:
        first, outs = next(iter(following.items()))
        path, seen = [first], {first: 0}
        while True:
            outs = following.get(path[-1])
            if not outs:           # dead end: inconsistent winding, cannot be a loop
                break
            nxt = outs.pop()
            if not outs:
                del following[path[-1]]
            if nxt in seen:        # closed; emit it and carry on from the shared vertex
                i = seen[nxt]
                loop = path[i:]
                if len(loop) >= 3:
                    loops.append(np.array(loop))
                for x in path[i + 1:]:
                    del seen[x]
                path = path[:i + 1]
                if len(path) == 1:
                    break
                continue
            seen[nxt] = len(path)
            path.append(nxt)
    return loops


def loop_length(v, loop):
    p = v[loop].astype(np.float64)
    return float(np.linalg.norm(p - np.roll(p, -1, axis=0), axis=1).sum())


def analyze(v, f, deep=False):
    """Mesh report. `deep` adds checks that take longer (touching vertices)."""
    if not len(f):
        return {"vertices": len(v), "triangles": 0, "watertight": False, "holes": 0, "boundary_edges": 0,
                "nonmanifold_edges": 0, "flipped_edges": 0, "degenerate_faces": 0, "components": 0,
                "size": [0, 0, 0], "min": [0, 0, 0], "max": [0, 0, 0], "area": 0.0, "volume": None,
                "inside_out": False, "largest_hole_mm": 0.0}
    e = build_edges(f)
    used = v[np.unique(f)]
    lo, hi = used.min(axis=0), used.max(axis=0)
    a, b = e.pairs()
    flipped = int((e.start[a] == e.start[b]).sum())
    boundary = int((e.count == 1).sum())
    nonmanifold = int((e.count > 2).sum())
    loops = boundary_loops(f, e) if boundary else []
    closed = boundary == 0 and nonmanifold == 0 and flipped == 0
    vol = volume(v, f) if closed else None
    double_area = np.linalg.norm(face_normals(v, f), axis=1)
    out = {
        "vertices": int(len(v)),
        "triangles": int(len(f)),
        "watertight": closed,
        "holes": len(loops),
        "largest_hole_mm": max((loop_length(v, l) for l in loops), default=0.0),
        "boundary_edges": boundary,
        "nonmanifold_edges": nonmanifold,
        "flipped_edges": flipped,
        "degenerate_faces": int((double_area <= 1e-12).sum()),
        "components": int(face_components(f, e).max() + 1),
        "size": (hi - lo).astype(float).tolist(),
        "min": lo.astype(float).tolist(),
        "max": hi.astype(float).tolist(),
        "area": float(double_area.sum() / 2),
        "volume": vol,
        "inside_out": bool(closed and vol < 0),
    }
    if deep:
        out["nonmanifold_vertices"] = int(len(nonmanifold_vertices(f, e)))
    return out

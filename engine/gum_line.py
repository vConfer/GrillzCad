"""
Find the teeth crowns on an open intraoral scan and pick the front N teeth.

Idea: the gum line and the gaps between teeth show up as concave valleys on
the scan surface. The facial and lingual sides of the front of the arch are
unrolled into flat images (arch position x height) of that concavity, then a
marker watershed splits each image into gum and individual teeth along the
valleys. Teeth are told apart by the dips in incisal-edge height between
neighbours (embrasures).

Assumes the scan normals point out of the teeth, `up` points from the gums
to the biting edge and `view` from the teeth towards the viewer.
"""
import numpy as np
import scipy.sparse as sp
import trimesh
from scipy import ndimage
from scipy.signal import find_peaks
from scipy.spatial import cKDTree


def concavity(mesh, smooth_iterations=10, rings=4):
    """Per-vertex concavity (>0 in valleys such as the gum line), unitless."""
    sm = mesh.copy()
    trimesh.smoothing.filter_taubin(sm, iterations=smooth_iterations)
    L = trimesh.smoothing.laplacian_calculation(sm, equal_weight=True)
    lap = L.dot(sm.vertices) - sm.vertices
    k = np.einsum("ij,ij->i", lap, sm.vertex_normals)
    A = sm.edges_sparse.astype(float) + sp.eye(len(sm.vertices))
    A = sp.diags(1.0 / np.asarray(A.sum(axis=1)).ravel()) @ A
    for _ in range(rings):
        k = A @ k
    return k / sm.edges_unique_length.mean()


def arch_coordinates(points, normals, view, up, center_back=25.0, arch_center=None):
    """Arch position s (mm, 0 = front), height h, and facial-ness of each point."""
    view = np.asarray(view, float) / np.linalg.norm(view)
    up = np.asarray(up, float) / np.linalg.norm(up)
    side = np.cross(up, view)
    x = points @ side
    z = points @ view
    if arch_center is None:
        arch_center = (float(np.median(x)), float(z.max() - center_back))
    cx, cz = arch_center
    ang = np.arctan2(x - cx, z - cz)
    s = ang * center_back
    radial = np.outer(np.sin(ang), side) + np.outer(np.cos(ang), view)
    facing = np.einsum("ij,ij->i", normals, radial)
    return s, points @ up, facing


def find_embrasures(s, h, pixel=0.25, prominence=0.35):
    """Arch positions of the dips in biting-edge height between teeth."""
    bins = np.round(s / pixel).astype(int)
    ub = np.unique(bins)
    top = ndimage.maximum(h, bins, ub)
    top = ndimage.gaussian_filter1d(np.asarray(top, float), 1.0)
    dips, _ = find_peaks(-top, prominence=prominence, distance=int(4.5 / pixel))
    return ub[dips] * pixel, (ub * pixel, top)


def _watershed_side(s, h, k, sel, teeth_bounds, other_bounds, pixel=0.1, crown_min=3.5, gum_below=11.0):
    from skimage.segmentation import watershed

    s0, h0 = s[sel].min(), h[sel].min()
    ix = np.round((s[sel] - s0) / pixel).astype(int)
    iy = np.round((h[sel] - h0) / pixel).astype(int)
    shape = (ix.max() + 1, iy.max() + 1)
    acc = np.zeros(shape)
    cnt = np.zeros(shape)
    np.add.at(acc, (ix, iy), k[sel])
    np.add.at(cnt, (ix, iy), 1)
    has = cnt > 0
    img = np.where(has, acc / np.maximum(cnt, 1), 0)
    # fill holes between samples from the nearest pixel with data
    _, (ni, nj) = ndimage.distance_transform_edt(~has, return_indices=True)
    img = img[ni, nj]
    img = ndimage.gaussian_filter(img, 1.0)
    mask = ndimage.binary_closing(has, iterations=3)

    # per-column top of the surface
    col_top = np.full(shape[0], -1)
    for i in range(shape[0]):
        js = np.flatnonzero(has[i])
        if len(js):
            col_top[i] = js.max()
    col_top = ndimage.maximum_filter1d(col_top, int(1.0 / pixel))

    markers = np.zeros(shape, dtype=int)
    jj = np.arange(shape[1])[None, :]
    top = col_top[:, None]
    markers[(jj < top - gum_below / pixel) & mask] = 1  # gum
    crown = (jj > top - crown_min / pixel) & (jj < top - 0.5 / pixel) & mask
    s_px = (np.arange(shape[0]) * pixel + s0)[:, None]
    for label, (a, b) in enumerate(teeth_bounds, start=3):
        m = crown & (s_px > a + 1.2) & (s_px < b - 1.2)
        markers[m] = label
    for a, b in other_bounds:
        m = crown & (s_px > a + 1.2) & (s_px < b - 1.2)
        markers[m] = 2
    seg = watershed(img, markers=markers, mask=mask)
    seg = _clean_teeth(seg, pixel, s0, teeth_bounds, other_bounds)
    out = seg[ix, iy]
    return out, (img, seg, markers, s0, h0)


def _clean_teeth(seg, pixel, s0, teeth_bounds, other_bounds):
    """
    Tidy the watershed result per tooth:
    - a tooth only owns the columns of its own interval (slivers that ran
      along a neighbour's biting edge go to that neighbour);
    - near the gaps between teeth the gum line rises (papilla), so nothing
      at a tooth's ends may hang lower than the lowest point of its middle
      part. That removes tabs that leak down into the gum.
    """
    out = seg.copy()
    s_cols = np.arange(seg.shape[0]) * pixel + s0
    owner = np.full(seg.shape[0], 2)
    for label, (a, b) in enumerate(teeth_bounds, start=3):
        owner[(s_cols >= a) & (s_cols < b)] = label
    for label, (a, b) in enumerate(teeth_bounds, start=3):
        wrong = (out == label) & (owner[:, None] != label)
        out[wrong] = owner[np.nonzero(wrong)[0]]
    for label in range(3, 3 + len(teeth_bounds)):
        # keep one connected piece per tooth; stray pixels go to the gum
        comp, n = ndimage.label(out == label)
        if n > 1:
            sizes = ndimage.sum(np.ones_like(comp), comp, range(1, n + 1))
            out[(comp > 0) & (comp != 1 + int(np.argmax(sizes)))] = 1
    for label, (a, b) in enumerate(teeth_bounds, start=3):
        w = b - a
        mid = np.flatnonzero((s_cols > a + 0.3 * w) & (s_cols < b - 0.3 * w) & (out == label).any(axis=1))
        if len(mid) == 0:
            continue
        lowest = int(np.percentile([np.flatnonzero(out[c] == label).min() for c in mid], 10))
        out[:, :lowest][out[:, :lowest] == label] = 1
    return out


def segment_front_teeth(scan, view, up, n_teeth=6, crop_depth=22.0, open_gaps=()):
    """
    Returns (tooth_face_mask, labels_per_face, info).
    labels: 0 unknown, 1 gum, 2 other teeth, 3.. the selected teeth,
    -1 inside a gap between teeth (never covered).
    open_gaps: indices i of chosen teeth where the space between tooth i and
        i+1 is a real gap (diastema). Whatever the scan holds between the two
        side walls there (often scanner noise or papilla) is left uncovered,
        and info["connectors"] gets a lingual bridge to keep the grill one piece.
    """
    view = np.asarray(view, float) / np.linalg.norm(view)
    up = np.asarray(up, float) / np.linalg.norm(up)
    front = scan.vertices @ view
    keep_faces = np.flatnonzero((scan.vertices[scan.faces] @ view).max(axis=1) >= front.max() - crop_depth)
    region = scan.submesh([keep_faces], append=True)
    region.merge_vertices()

    k = concavity(region)
    s, h, facing = arch_coordinates(region.vertices, region.vertex_normals, view, up)

    emb, profile = find_embrasures(s, h)
    # teeth intervals between embrasures; pick n consecutive ones closest to the front
    edges = np.concatenate([[s.min()], emb, [s.max()]])
    teeth = list(zip(edges[:-1], edges[1:]))
    if len(teeth) < n_teeth:
        raise ValueError(f"Found only {len(teeth)} teeth in the front of the scan")
    inner = list(range(1, len(teeth) - 1))  # complete teeth only
    best = None
    for st in range(len(teeth) - n_teeth + 1):
        group = teeth[st:st + n_teeth]
        if st not in inner or st + n_teeth - 1 not in inner:
            continue
        center = abs((group[0][0] + group[-1][1]) / 2)
        if best is None or center < best[0]:
            best = (center, st)
    if best is None:
        best = (0, max(0, (len(teeth) - n_teeth) // 2))
    st = best[1]
    chosen = teeth[st:st + n_teeth]
    others = teeth[:st] + teeth[st + n_teeth:]

    vlabel = np.zeros(len(region.vertices), dtype=int)
    debug = {}
    # GUESS: crowns are at most ~11 mm tall on the facial side and the lingual
    # gum line (weaker valley) sits within ~7 mm of the biting edge.
    for name, sel, gum_below in (("facial", facing > 0.25, 11.0), ("lingual", facing < -0.25, 7.0)):
        if sel.sum() < 100:
            continue
        lab, dbg = _watershed_side(s, h, k, sel, chosen, others, gum_below=gum_below)
        vlabel[np.flatnonzero(sel)] = lab
        debug[name] = dbg

    # edges / biting surfaces: nearest labelled vertex
    known = vlabel > 0
    if known.any() and (~known).any():
        _, nn = cKDTree(region.vertices[known]).query(region.vertices[~known])
        vlabel[~known] = vlabel[known][nn]

    # map back to scan faces (majority over the face's vertices)
    flab = np.zeros(len(scan.faces), dtype=int)
    fl = vlabel[region.faces]
    flab_region = np.array([np.bincount(row).argmax() for row in fl])
    # region was built from keep_faces in order
    flab[keep_faces] = flab_region
    gaps, connectors = [], []
    if open_gaps:
        x = region.vertices @ np.cross(up, view)
        z = region.vertices @ view
        center = (float(np.median(x)), float(z.max() - 25.0))
        fs, fh, ffacing = arch_coordinates(region.triangles_center, region.face_normals, view, up, arch_center=center)
        side = np.cross(up, view)
        ang = fs / 25.0
        tangent = np.outer(np.cos(ang), side) - np.outer(np.sin(ang), view)
        along = np.einsum("ij,ij->i", region.face_normals, tangent)
        for gi in open_gaps:
            e = chosen[gi][1]
            near = np.abs(fs - e) < 3.0
            top = fh[near].max()
            high = fh > top - 4.0
            lw = near & high & (along > 0.6) & (fs < e + 1.0)
            rw = near & high & (along < -0.6) & (fs > e - 1.0)
            s_l = float(np.median(fs[lw])) if lw.any() else e - 0.3
            s_r = float(np.median(fs[rw])) if rw.any() else e + 0.3
            if s_r <= s_l:
                s_l, s_r = e - 0.3, e + 0.3
            # the space between teeth widens towards the gum (embrasure), and
            # scanners often fill it with a web of noise: widen the opening
            # below the contact point
            widen = np.clip((top - 3.5 - fh) * 0.6, 0.0, 2.0)
            inside = (fs > s_l + 0.15 - widen) & (fs < s_r - 0.15 + widen)
            flab[keep_faces[inside]] = -1
            gaps.append((s_l, s_r))
            # lingual bridge at the middle of the crown height
            hb = top - 3.0
            ends = []
            for target in (s_l - 1.2, s_r + 1.2):
                cand = (ffacing < -0.25) & (np.abs(fh - hb) < 0.6)
                if not cand.any():
                    break
                i = int(np.argmin(np.abs(fs[cand] - target) + np.abs(fh[cand] - hb) * 0.5))
                f = np.flatnonzero(cand)[i]
                ends.append((region.triangles_center[f], region.face_normals[f]))
            if len(ends) == 2:
                connectors.append(ends)

    tooth_mask = flab >= 3
    info = {
        "gaps_mm": gaps,
        "connectors": connectors,
        "embrasures_mm": emb.tolist(),
        "teeth_intervals_mm": [list(map(float, t)) for t in chosen],
        "profile": profile,
        "debug": debug,
    }
    return tooth_mask, flab, info


def erode_faces(mesh, face_mask, distance, toward=None):
    """
    Shrink a face selection by `distance` mm from its border.
    toward: optional face mask; only border shared with those faces counts
    (e.g. erode away from the gum but not from a gap).
    """
    faces = np.flatnonzero(face_mask)
    if distance <= 0 or len(faces) == 0:
        return face_mask
    if toward is None:
        sub = mesh.submesh([faces], append=True)
        edges = sub.edges_sorted
        uniq, counts = np.unique(edges, axis=0, return_counts=True)
        border_pts = sub.vertices[np.unique(uniq[counts == 1])]
    else:
        verts_in = np.unique(mesh.faces[faces])
        verts_other = np.unique(mesh.faces[np.flatnonzero(toward)])
        border_pts = mesh.vertices[np.intersect1d(verts_in, verts_other)]
    if len(border_pts) == 0:
        return face_mask
    d, _ = cKDTree(border_pts).query(mesh.triangles_center[faces])
    out = np.zeros_like(face_mask)
    out[faces[d >= distance]] = True
    return out


def region_field(mesh, face_mask, margins):
    """
    Smooth per-vertex field for a face selection: about +d mm inside, where d is
    the distance to the nearest border, minus that border's margin. Its zero
    contour is the eroded border, but smooth instead of following triangles.
    margins: list of (toward_face_mask or None, margin_mm). None means any
        border of the selection.
    """
    faces = np.flatnonzero(face_mask)
    inside = np.zeros(len(mesh.vertices), bool)
    inside[mesh.faces[faces]] = True
    outside = np.zeros(len(mesh.vertices), bool)
    outside[mesh.faces[np.flatnonzero(~face_mask)]] = True
    border = inside & outside
    d_all, _ = cKDTree(mesh.vertices[border]).query(mesh.vertices)
    field = np.where(inside, d_all, -d_all)
    for toward, margin in margins:
        if toward is None:
            b = border
        else:
            near = np.zeros(len(mesh.vertices), bool)
            near[mesh.faces[np.flatnonzero(toward)]] = True
            b = border & near
        if not b.any():
            continue
        d, _ = cKDTree(mesh.vertices[b]).query(mesh.vertices[inside])
        field[inside] = np.minimum(field[inside], d - margin)
    return field

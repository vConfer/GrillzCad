"""
Flat maps of a piece of surface.

Stones are packed and letters are laid out on a flat map (a chart) whose distances match the
distances on the metal as closely as possible: the piece is unrolled with as little stretch as
possible (least squares conformal map, then as-rigid-as-possible refinement). The chart keeps a
picture of the 3D position and normal for every point of the map, so going back to the surface is
a lookup, never a projection along one direction.

u runs to the right and v up when the surface is seen from outside, so nothing can come out mirrored.
"""
import numpy as np
import scipy.sparse as sp
from scipy import ndimage
from scipy.sparse.linalg import splu

from backend.geometry import topology
from backend.geometry.sdf import _expand


class ChartError(ValueError):
    pass


def largest_piece(f):
    if not len(f):
        raise ChartError("There is no free surface here.")
    part = topology.face_components(f)
    return f[part == np.bincount(part).argmax()]


def _flatten(v, f, rounds=12):
    """Complex map coordinate per vertex."""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    e = np.linalg.norm(b - a, axis=1)
    x = (b - a) / np.maximum(e, 1e-12)[:, None]
    n = np.cross(b - a, c - a)
    double = np.maximum(np.linalg.norm(n, axis=1), 1e-12)
    y = np.cross(n / double[:, None], x)
    z = np.stack([np.zeros(len(f), complex), e + 0j, ((c - a) * x).sum(1) + 1j * ((c - a) * y).sum(1)], 1)
    w = z[:, [2, 0, 1]] - z[:, [1, 2, 0]]                     # edge opposite to each corner
    row = np.repeat(np.arange(len(f)), 3)
    m = sp.csc_matrix(((w / np.sqrt(double)[:, None]).ravel(), (row, f.ravel())), (len(f), len(v)))
    far = np.linalg.norm(v - v[f[0, 0]], axis=1).argmax()     # hold two points that lie far apart
    other = np.linalg.norm(v - v[far], axis=1).argmax()
    pins = np.array([far, other])
    free = np.setdiff1d(np.arange(len(v)), pins)
    u = np.zeros(len(v), complex)
    u[pins] = 0, np.linalg.norm(v[far] - v[other])
    mf = m[:, free]
    h = (mf.conj().T @ mf + 1e-12 * sp.eye(len(free))).tocsc()
    u[free] = splu(h).solve(-(mf.conj().T @ (m[:, pins] @ u[pins])))
    got = np.abs(np.imag(np.conj(u[f[:, 1]] - u[f[:, 0]]) * (u[f[:, 2]] - u[f[:, 0]]))).sum()
    u *= np.sqrt(double.sum() / max(got, 1e-12))
    # as rigid as possible: rotate every triangle to its best angle, then fit the points to them
    cot = np.clip(-np.real(np.conj(w[:, [1, 2, 0]]) * w[:, [2, 0, 1]]) / double[:, None], 0.02, 20)
    i, j = f[:, [1, 2, 0]], f[:, [2, 0, 1]]                   # the edge opposite to corner k, weight cot[k]
    dz = np.take_along_axis(z, np.tile([1, 2, 0], (len(f), 1)), 1) - np.take_along_axis(z, np.tile([2, 0, 1], (len(f), 1)), 1)
    lap = sp.coo_matrix((np.r_[-cot.ravel(), -cot.ravel()], (np.r_[i.ravel(), j.ravel()], np.r_[j.ravel(), i.ravel()])),
                        (len(v),) * 2).tocsc()
    lap = lap - sp.diags(np.asarray(lap.sum(axis=1)).ravel()) + 1e-9 * sp.eye(len(v))
    solve = splu(lap.tocsc())
    for _ in range(rounds):
        r = (cot * (u[i] - u[j]) * np.conj(dz)).sum(axis=1)
        d = cot * dz * (r / np.maximum(np.abs(r), 1e-12))[:, None]
        rhs = np.bincount(i.ravel(), d.real.ravel(), len(v)) + 1j * np.bincount(i.ravel(), d.imag.ravel(), len(v)) \
            - np.bincount(j.ravel(), d.real.ravel(), len(v)) - 1j * np.bincount(j.ravel(), d.imag.ravel(), len(v))
        u = solve.solve(rhs.real) + 1j * solve.solve(rhs.imag)
    return u


class Chart:
    """
    v, f: a connected open piece of surface. up: direction in space that becomes +v.
    anchor: point that becomes the origin of the map and where `up` is measured (else the whole piece).
    even: mm; bumps and grooves smaller than this are evened out of the positions and normals.
    """

    def __init__(self, v, f, up=(0, 1, 0), anchor=None, pitch=0.05, even=0.0):
        used, inverse = np.unique(f, return_inverse=True)
        self.v, self.f = np.asarray(v, np.float64)[used], inverse.reshape(-1, 3)
        self.used, self.pitch, self.calm = used, pitch, False
        if len(self.f) < 8:
            raise ChartError("There is too little free surface here.")
        z = _flatten(self.v, self.f)
        t = self.v[self.f]
        area = topology.face_normals(self.v, self.f)
        # direction of `up` on the map: gradient of the height, averaged
        zt = z[self.f]
        flat = np.imag(np.conj(zt[:, 1] - zt[:, 0]) * (zt[:, 2] - zt[:, 0]))
        h = t @ np.asarray(up, float)
        g = 1j * sum(h[:, k] * (zt[:, (k + 2) % 3] - zt[:, (k + 1) % 3]) for k in range(3))
        w = np.ones(len(self.f))
        if anchor is not None:
            d = np.linalg.norm(t.mean(axis=1) - anchor, axis=1)
            w = np.exp(-(d / max(0.8, d.min() * 1.5)) ** 2)
        g = (g * w).sum()
        if abs(g) > 1e-9:
            z = z * np.exp(1j * (np.pi / 2 - np.angle(g)))
        if anchor is None:
            z = z - (z.real.min() + z.real.max()) / 2 - 1j * (z.imag.min() + z.imag.max()) / 2
        else:
            z = z - self._at(np.asarray(anchor, float), z)
        self.uv = np.stack([z.real, z.imag], 1)
        size = np.linalg.norm(area, axis=1)
        self.flipped = float(size[flat <= 0].sum() / max(size.sum(), 1e-12))        # share of the surface, not of the triangles
        with np.errstate(divide="ignore", invalid="ignore"):
            self.stretch = np.abs(flat / np.linalg.norm(area, axis=1) - 1)
        self._raster(even)

    def _at(self, p, z):
        """Map coordinate of the surface point closest to p."""
        from backend.geometry.shell import closest_on_triangle
        near = np.argsort(np.linalg.norm(self.v[self.f].mean(axis=1) - p, axis=1))[:60]
        b, d = closest_on_triangle(np.repeat(p[None], len(near), 0), self.v[self.f[near]])
        k = d.argmin()
        return (b[k] * z[self.f[near[k]]]).sum()

    def _raster(self, even):
        pad = 6
        self.lo = self.uv.min(axis=0) - pad * self.pitch
        shape = np.ceil((self.uv.max(axis=0) - self.lo) / self.pitch).astype(int) + pad
        if np.prod(shape, dtype=float) > 3e7:
            raise ChartError("This piece of surface is too large.")
        t = (self.uv[self.f] - self.lo) / self.pitch
        lo, hi = np.ceil(t.min(axis=1)).astype(int), np.floor(t.max(axis=1)).astype(int)
        size = np.maximum(hi - lo + 1, 0)
        k, o = _expand(size[:, 0] * size[:, 1])
        q = np.stack([lo[k, 0] + o // np.maximum(size[k, 1], 1), lo[k, 1] + o % np.maximum(size[k, 1], 1)], 1)
        a, b, c = t[k, 0], t[k, 1], t[k, 2]
        cross = lambda p, r: p[:, 0] * r[:, 1] - p[:, 1] * r[:, 0]
        full = cross(b - a, c - a)
        ok = full > 1e-12
        with np.errstate(divide="ignore", invalid="ignore"):
            wb, wc = cross(q - a, c - a) / full, cross(b - a, q - a) / full
        ok &= (wb >= -1e-9) & (wc >= -1e-9) & (wb + wc <= 1 + 1e-9)
        k, q, wb, wc = k[ok], q[ok], wb[ok], wc[ok]
        flat = np.ravel_multi_index(q.T, shape)
        # two sheets on the same spot mean that the piece cannot be laid flat
        fn = topology.face_normals(self.v, self.f)
        n = np.stack([np.bincount(self.f.ravel(), np.repeat(fn[:, i], 3), len(self.v)) for i in range(3)], 1)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        mix = lambda x: x[self.f[k, 0]] * (1 - wb - wc)[:, None] + x[self.f[k, 1]] * wb[:, None] + x[self.f[k, 2]] * wc[:, None]
        pos = np.zeros((np.prod(shape), 3))
        nor = np.zeros_like(pos)
        pos[flat], nor[flat] = mix(self.v), mix(n)
        mask = np.zeros(np.prod(shape), bool)
        mask[flat] = True
        mask = mask.reshape(shape)
        holes = ndimage.binary_closing(mask, iterations=1)
        part, count = ndimage.label(~holes)                       # pinholes are closed; the window of an open face stays open
        if count > 1:
            size = np.bincount(part.ravel()) * self.pitch ** 2
            edge = np.unique(np.r_[part[0], part[-1], part[:, 0], part[:, -1]])
            small = size < 0.5
            small[0], small[edge] = False, False
            holes |= small[part]
        near = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
        self.mask = holes
        pos, nor = pos.reshape(*shape, 3)[tuple(near)], nor.reshape(*shape, 3)[tuple(near)]
        # beyond the edge the surface goes on straight, so that lookups near the edge stay sensible
        ij = np.stack(np.meshgrid(*[np.arange(s) for s in shape], indexing="ij"))
        step = (ij - near) * self.pitch
        self.n = nor
        right, ahead = self._axes(pos, nor, mask)
        self.p = pos + right * step[0][..., None] + ahead * step[1][..., None]
        if even > 0:
            self.even_out(even)

    @staticmethod
    def _axes(pos, nor, mask):
        """Unit directions of u and v in space on every pixel."""
        g = np.gradient(ndimage.gaussian_filter(pos, (2, 2, 0)), axis=0)
        g = np.where(mask[..., None], g, 0)
        near = ndimage.distance_transform_edt(~ndimage.binary_erosion(mask, iterations=3, border_value=0),
                                              return_distances=False, return_indices=True) if mask.any() else None
        g = g[tuple(near)] if near is not None else g
        g = g - (g * nor).sum(-1, keepdims=True) * nor
        right = g / np.maximum(np.linalg.norm(g, axis=-1, keepdims=True), 1e-12)
        return right, np.cross(nor, right)

    def even_out(self, mm):
        """Even out bumps smaller than mm in the positions; normals follow the evened surface."""
        s = mm / 2 / self.pitch
        self.p = ndimage.gaussian_filter(self.p, (s, s, 0), mode="nearest")
        a, b = np.gradient(self.p, axis=0), np.gradient(self.p, axis=1)
        n = np.cross(a, b)
        self.n = n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-12)

    def evened(self, mm, up):
        """A new chart of the same piece with bumps and grooves smaller than mm bridged, so sizes hold on what is left."""
        self.even_out(mm)
        s = 3
        p, mask = self.p[::s, ::s], self.mask[::s, ::s]
        k = np.arange(mask.size).reshape(mask.shape)
        a, b, c, d = k[:-1, :-1], k[1:, :-1], k[1:, 1:], k[:-1, 1:]
        ok = mask[:-1, :-1] & mask[1:, :-1] & mask[1:, 1:] & mask[:-1, 1:]
        f = np.vstack([np.stack([a[ok], b[ok], c[ok]], 1), np.stack([a[ok], c[ok], d[ok]], 1)])
        start = self.look(self.p, [[0.0, 0.0]])[0]
        return Chart(p.reshape(-1, 3), largest_piece(f), up, start, self.pitch)

    def tidy(self, r):
        """Drop slivers and whiskers of the area that are narrower than 2 r, keeping the largest part."""
        far = ndimage.distance_transform_edt(np.pad(self.mask, 1))[1:-1, 1:-1] * self.pitch > r
        if not far.any():
            return
        back = ndimage.distance_transform_edt(~far) * self.pitch <= r
        part, count = ndimage.label(back & self.mask)
        if count:
            self.mask = part == np.bincount(part.ravel())[1:].argmax() + 1

    def calm_normals(self, mm):
        """Average the normals over about mm, leaving the positions alone."""
        self.calm = True
        s = mm / self.pitch
        n = ndimage.gaussian_filter(np.where(self.mask[..., None], self.n, self.n), (s, s, 0), mode="nearest")
        self.n = n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-12)

    # ---- lookups ---------------------------------------------------------------------------------
    def look(self, image, uv):
        c = (np.asarray(uv, float) - self.lo).T / self.pitch
        if image.ndim == 2:
            return ndimage.map_coordinates(image, c, order=1, mode="nearest")
        return np.stack([ndimage.map_coordinates(image[..., k], c, order=1, mode="nearest") for k in range(image.shape[2])], 1)

    def lift(self, uv):
        """Position and unit normal on the surface."""
        n = self.look(self.n, uv)
        return self.look(self.p, uv), n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)

    def inside(self, uv):
        return self.look(self.mask.astype(float), uv) > 0.5

    def edge_distance(self):
        """mm to the edge of the piece, negative outside."""
        return self.pitch * (ndimage.distance_transform_edt(self.mask) - ndimage.distance_transform_edt(~self.mask))

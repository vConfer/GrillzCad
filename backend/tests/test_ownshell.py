"""Shells made in another program: the inside, the way up, the teeth, the clean-up and a thicker outside."""
import numpy as np
import pytest
from scipy.spatial import cKDTree

from backend.geometry import fitting, ownshell, pave, shell, solid
from backend.geometry.shell import INNER
from backend.geometry.segmentation import Surface
from backend.geometry.topology import analyze
from backend.tests.test_api import client, run  # noqa: F401
from backend.tests.test_dental import arch  # noqa: F401


@pytest.fixture(scope="module")
def six(arch):  # noqa: F811
    """A grill over six front teeth as another program would save it: points and triangles, nothing else."""
    v, f, labels, teeth = arch
    chosen = [t.label for t in teeth if t.position <= 3]
    r = shell.build_shell(v, f, labels, chosen, shell.ShellParams(pitch=0.22, thickness=0.9))
    own = labels[labels > 0][cKDTree(v[labels > 0]).query(r.v)[1]]
    return np.asarray(r.v, np.float64), np.asarray(r.f), np.asarray(r.labels), own


@pytest.fixture(scope="module")
def known(six):
    v, f, _, _ = six
    labels = ownshell.label_inside(v, f, ownshell.room_for_teeth(v, f))
    return labels, ownshell.split_teeth(v, f, labels)


def test_the_inside_is_found_without_a_scan(six, known):
    _, _, true, _ = six
    labels = known[0]
    assert ((labels == INNER) & (true == INNER)).sum() > 0.93 * (true == INNER).sum()
    assert ((labels == INNER) & (true == 0)).sum() < 0.02 * (true == 0).sum()


def test_every_tooth_is_found(six, known):
    v, _, _, own = six
    gv, gf, tooth, cuts = known[1]
    assert len(cuts) == 7 and set(np.unique(tooth)) - {0} == set(range(1, 7))
    marked = tooth > 0
    real = own[cKDTree(v).query(gv[marked])[1]]
    names = [np.bincount(real[tooth[marked] == k]).argmax() for k in range(1, 7)]
    assert len(set(names)) == 6
    assert np.mean(np.array(names)[tooth[marked] - 1] == real) > 0.9


def test_the_number_of_teeth_can_be_given(six, known):
    v, f, _, _ = six
    for n in (1, 5):
        *_, tooth, cuts = ownshell.split_teeth(v, f, known[0], n)
        assert len(cuts) == n + 1 and tooth.max() == n


@pytest.mark.parametrize("turn", [np.eye(3), np.diag([1.0, -1, -1]), np.array([[0, 1.0, 0], [-1, 0, 0], [0, 0, 1]]), np.diag([-1.0, 1, -1])])
def test_a_shell_is_stood_the_right_way_up(six, turn):
    v, f, _, _ = six
    c = v.mean(axis=0)
    r, room = ownshell.way_up((v - c) @ turn.T, f)
    assert room > 15
    np.testing.assert_allclose(r @ turn @ [0, 1, 0], [0, 1, 0], atol=0.35)
    np.testing.assert_allclose(r @ turn @ [0, 0, 1], [0, 0, 1], atol=0.35)


def test_a_clean_shell_is_not_changed(six):
    v, f, _, _ = six
    w, g, log = ownshell.make_solid(v, f)
    assert not log and len(g) == len(f)
    assert cKDTree(v).query(w)[0].max() < 1e-3


def test_a_skin_gets_a_wall_on_the_inside(six):
    v, f, true, _ = six
    skin = f[(true[f] == 0).all(axis=1)]
    used, skin = np.unique(skin, return_inverse=True)
    w, g, log = ownshell.make_solid(v[used], skin.reshape(-1, 3), 0.8)
    a = analyze(w, g)
    assert log and a["watertight"] and a["components"] == 1
    assert np.percentile(cKDTree(w).query(v[used])[0], 90) < 0.2             # the look stays


def test_loose_parts_become_one_metal():
    import manifold3d as m3
    a, b = m3.Manifold.sphere(5, 48), m3.Manifold.sphere(5, 48).translate([6, 0, 0])
    (va, fa), (vb, fb) = solid.from_solid(a), solid.from_solid(b)
    w, g, log = ownshell.make_solid(np.vstack([va, vb]).astype(float), np.vstack([fa, fb + len(va)]))
    r = analyze(w, g)
    assert log and r["components"] == 1 and r["watertight"]
    assert r["volume"] == pytest.approx((a + b).volume(), rel=0.02)


def test_small_folds_are_smoothed_and_the_rest_stays(six):
    v, f, _, _ = six
    n = Surface(v, f).n
    k = np.linalg.norm(v - v[len(v) // 3], axis=1).argsort()[:3]
    bent = v.copy()
    bent[k] -= 0.45 * n[k] * [[1], [-0.4], [0.2]] + 0.35 * np.roll(n[k], 1, axis=1)
    w, left, most = ownshell.untangle(bent, f)
    far = np.linalg.norm(v - v[k[0]], axis=1) > 3
    assert left == 0
    np.testing.assert_allclose(w[far], bent[far], atol=1e-5)


def test_the_outside_grows_and_the_inside_stays(six, known):
    v, f, _, _ = six
    labels = known[0]
    w, left = ownshell.thicker(v, f, labels, 0.3)
    assert left == 0
    np.testing.assert_array_equal(w[labels == INNER], v[labels == INNER])
    out = (labels == 0) & (Surface(v, f).n[:, 2] > 0.7)
    grown = fitting.wall_thickness(w, f, labels)[out] - fitting.wall_thickness(v, f, labels)[out]
    assert np.nanmedian(grown) == pytest.approx(0.3, abs=0.04)
    assert w[:, 1].min() > v[:, 1].min() - 0.1                               # not towards the gum
    a = analyze(w, f)
    assert a["watertight"] and a["components"] == 1


def test_the_far_cusp_is_no_front():
    y, z = np.meshgrid(np.linspace(-4, 4, 60), np.linspace(-4, 4, 60), indexing="ij")
    hill = 3 * np.exp(-(z - 2) ** 2) + 2.6 * np.exp(-(z + 2) ** 2)           # two cusps, one behind the other
    p = np.stack([y.ravel(), hill.ravel(), z.ravel()], 1)
    hidden = pave._hidden(p, np.array([0, 0, 1.0]), 0.13)
    assert not hidden[p[:, 2] > 2].any()
    assert hidden[(p[:, 2] < -0.2) & (p[:, 2] > -1.6) & (np.abs(p[:, 0]) < 3.5) & (p[:, 1] < 2)].mean() > 0.75


def test_own_shell_api(client, six):  # noqa: F811
    v, f, _, _ = six
    up = np.eye(4)
    up[:3, :3] = np.diag([1, -1, -1])
    m, a = run(client, "own_shell", {"objects": [{"name": "Shell"}], "params": {"turn": True, "skin": 1.0}},
               {"v0": (v @ up[:3, :3].T).astype(np.float32), "f0": f.astype(np.uint32)}, 120)
    assert len(m["teeth"]) == 6 and m["watertight"] and m["pieces"] == 1 and not m["log"]
    assert m["wall"] == pytest.approx(0.9, abs=0.15)
    turned = np.array(m["matrix"]).reshape(4, 4).T
    np.testing.assert_allclose(turned[:3, :3] @ up[:3, :3] @ [0, 1, 0], [0, 1, 0], atol=0.35)
    assert set(np.unique(a["labels1"])) - {0} == set(range(1, 7))


def test_a_narrow_way_round_is_left_out_but_not_from_a_frame():
    n = 81
    x, y = np.meshgrid(np.linspace(0, 16, n), np.linspace(0, 8, n // 2 + 1), indexing="ij")
    v = np.stack([x.ravel(), y.ravel(), 0 * x.ravel()], 1)
    k = np.arange(x.size).reshape(x.shape)
    a, b, c, d = k[:-1, :-1].ravel(), k[1:, :-1].ravel(), k[1:, 1:].ravel(), k[:-1, 1:].ravel()
    f = np.vstack([np.stack([a, b, c], 1), np.stack([a, c, d], 1)])
    m = v[f].mean(axis=1)
    f = f[(m[:, 0] < 8) | ((m[:, 1] > 3.4) & (m[:, 1] < 4.6)) | (m[:, 0] > 13)]         # 8 x 8, a strip, 3 x 8
    left = v[pave._body(v, f)]
    assert left[..., 0].max() < 10.5 and left[..., 0].min() == 0

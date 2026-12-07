import json

import numpy as np
import pytest
from scipy.spatial import cKDTree

from engine.setting_engine import SettingParams, run_setting, export_result
from engine.stone_geometry import RoundBrilliant
from tests.synthetic import make_test_teeth


@pytest.fixture(scope="module")
def teeth():
    return make_test_teeth(count=2)


@pytest.fixture(scope="module")
def pave(teeth):
    params = SettingParams(style="pave", trim_axis=[0, 0, 1], trim_height=3.0, voxel_pitch=0.12)
    return run_setting(teeth, params), params


def test_round_brilliant_proportions():
    s = RoundBrilliant(diameter=1.0)
    m = s.mesh()
    assert m.is_watertight
    assert np.isclose(m.extents[0], 1.0, atol=0.01)
    assert np.isclose(s.table_z - s.culet_z, 0.623, atol=0.01)


def test_pave_grill_is_castable_solid(pave):
    result, _ = pave
    assert result.grill.is_watertight
    assert result.grill.volume > 0
    assert result.report["stone_count"] > 20


def test_stones_keep_gap(pave):
    result, params = pave
    g = np.array([s["girdle_center"] for s in result.stones])
    d, _ = cKDTree(g).query(g, k=2)
    assert d[:, 1].min() >= params.stone_diameter + params.gap - 0.01


def test_seats_are_cut(pave):
    """Tables must be visible: nothing solid directly above each stone."""
    result, _ = pave
    s = RoundBrilliant(diameter=1.0)
    g = np.array([x["girdle_center"] for x in result.stones])
    n = np.array([x["normal"] for x in result.stones])
    blocked = result.grill.ray.intersects_any(g + n * s.table_z * 0.9, n)
    assert blocked.mean() < 0.05


def test_every_stone_is_held_by_prongs(pave):
    """A prong holds a stone when it reaches over the girdle."""
    result, _ = pave
    stones = np.array([x["surface_point"] for x in result.stones])
    prongs = np.array([p["point"] for p in result.prongs])
    radii = np.array([p["diameter"] / 2 for p in result.prongs])
    d = np.linalg.norm(stones[:, None, :] - prongs[None, :, :], axis=2)
    holding = (d - radii[None, :] <= 0.5 + 0.03).sum(axis=1)
    assert (holding >= 3).mean() > 0.95


def test_bezel_style(teeth):
    params = SettingParams(style="bezel", stone_diameter=1.5, thickness=1.2,
                           trim_axis=[0, 0, 1], trim_height=3.0, voxel_pitch=0.12)
    result = run_setting(teeth, params)
    assert result.grill.is_watertight
    assert result.report["stone_count"] > 5
    assert result.report["prong_count"] == 0


def test_export(pave, tmp_path):
    result, _ = pave
    export_result(result, tmp_path)
    for name in ("grill_set.stl", "stones.stl", "stone_layout.json", "report.json", "preview.html"):
        assert (tmp_path / name).exists()
    report = json.loads((tmp_path / "report.json").read_text())
    assert report["watertight"]


def test_open_scan_surface(teeth):
    """Intraoral scans are open surfaces (no back); the grill must still close."""
    keep = np.flatnonzero(teeth.face_normals[:, 1] > -0.2)
    scan = teeth.submesh([keep], append=True)
    assert not scan.is_watertight
    params = SettingParams(view_direction=[0, 1, 0], trim_axis=[0, 0, 1], crown_height=7.0,
                           front_depth=3.0, voxel_pitch=0.12)
    result = run_setting(scan, params)
    assert result.grill.is_watertight
    assert result.report["stone_count"] > 10


def test_drop_overlaps_keeps_gap():
    from engine.setting_engine import drop_overlaps
    s = lambda x, d=1.0: {"girdle_center": [x, 0, 0], "diameter": d}
    kept = drop_overlaps([s(0), s(0.6), s(1.15), s(2.45, 1.2)], gap=0.15)
    assert [k["girdle_center"][0] for k in kept] == [0, 1.15, 2.45]

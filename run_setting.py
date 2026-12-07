import argparse

from engine.mesh_cleaner import clean_mesh
from engine.mesh_loader import load_mesh
from engine.setting_engine import SettingParams, run_setting, export_result


def vec(s):
    return [float(x) for x in s.split(",")]


def build_parser(description="Set diamonds on a grill built from a teeth STL."):
    ap = argparse.ArgumentParser(description=description)
    ap.add_argument("input_stl", help="watertight teeth / stone-model STL in mm")
    ap.add_argument("--output", default="outputs_setting")
    ap.add_argument("--style", choices=["pave", "bezel"], default="pave")
    ap.add_argument("--stone-diameter", type=float, default=1.0)
    ap.add_argument("--gap", type=float, default=0.12)
    ap.add_argument("--edge-margin", type=float, default=0.3)
    ap.add_argument("--thickness", type=float, default=1.0)
    ap.add_argument("--girdle-depth", type=float, default=None)
    ap.add_argument("--prong-diameter", type=float, default=None)
    ap.add_argument("--prong-height", type=float, default=0.05)
    ap.add_argument("--view", type=vec, default=None, help="front direction x,y,z (towards viewer)")
    ap.add_argument("--trim-axis", type=vec, default=None, help="gum trim plane normal x,y,z")
    ap.add_argument("--trim-height", type=float, default=None, help="mm above lowest point along trim axis")
    ap.add_argument("--crown-height", type=float, default=None, help="keep top N mm along trim axis")
    ap.add_argument("--front-depth", type=float, default=None, help="keep N mm back from the front (needs --view)")
    ap.add_argument("--fit-gap", type=float, default=0.05, help="mm gap between tooth and grill (open scans)")
    ap.add_argument("--teeth", type=int, default=None,
                    help="cover the front N teeth, following the gum line (open scans; needs --view and --trim-axis)")
    ap.add_argument("--gum-margin", type=float, default=0.4, help="mm the grill stops short of the gum line")
    ap.add_argument("--front-gap", action="store_true",
                    help="real gap between the 2 front teeth: keep it open, bridge it on the back")
    ap.add_argument("--voxel", type=float, default=0.1, help="grill surface resolution in mm")
    return ap


def params_from_args(a):
    return SettingParams(
        style=a.style, stone_diameter=a.stone_diameter, gap=a.gap, edge_margin=a.edge_margin,
        thickness=a.thickness, girdle_depth=a.girdle_depth, prong_diameter=a.prong_diameter,
        prong_height=a.prong_height, view_direction=a.view, trim_axis=a.trim_axis,
        trim_height=a.trim_height, crown_height=a.crown_height, front_depth=a.front_depth,
        fit_gap=a.fit_gap, voxel_pitch=a.voxel, teeth_count=a.teeth, gum_margin=a.gum_margin,
        open_front_gap=a.front_gap,
    )


def load_teeth(path):
    teeth = clean_mesh(load_mesh(path))
    if not teeth.is_watertight:
        parts = teeth.split(only_watertight=False)
        teeth = max(parts, key=lambda m: len(m.faces))  # drop scan debris
        print("Open scan surface: building the grill on the air side of the scan.")
    return teeth


def main():
    a = build_parser().parse_args()
    params = params_from_args(a)
    teeth = load_teeth(a.input_stl)
    result = run_setting(teeth, params)
    out = export_result(result, a.output)
    r = result.report
    print(f"Stones: {r['stone_count']} ({r['approx_total_carat']} ct approx), prongs: {r['prong_count']}")
    if r["stones_dropped_too_thin"]:
        print(f"Dropped {r['stones_dropped_too_thin']} stones where the metal is too thin for the culet")
    print(f"Metal: {r['metal_volume_mm3']} mm3, 14k ~{r['metal_weight_g']['14k']} g, watertight={r['watertight']}")
    if "gum_contact_mm2" in r:
        print(f"Gum contact: {r['gum_contact_mm2']} mm2, pieces: {r['pieces']}, gaps: {r['open_gaps_mm']}")
    print(f"Output: {out} (open preview.html in a browser)")


if __name__ == "__main__":
    main()

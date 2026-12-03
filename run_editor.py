from editor.server import EditorSession, serve
from run_setting import build_parser, params_from_args, load_teeth


def main():
    ap = build_parser("Open the interactive stone editor for a teeth STL.")
    ap.set_defaults(output="outputs_editor")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    session = EditorSession(load_teeth(a.input_stl), params_from_args(a), a.output)
    serve(session, port=a.port, open_browser=not a.no_browser)


if __name__ == "__main__":
    main()

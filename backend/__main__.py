"""Start the app:  python -m backend  [--port 8787] [--no-browser] [--dev]"""
import argparse
import threading
import webbrowser


def main():
    import uvicorn
    from backend.main import create_app

    ap = argparse.ArgumentParser(prog="python -m backend", description="Grand Couer CAD")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--dev", action="store_true",
                    help="API only; run `npm run dev` in frontend/ for the interface")
    args = ap.parse_args()

    app = create_app(extra_origins=["http://localhost:5173", "http://127.0.0.1:5173"] if args.dev else [])
    url = f"http://127.0.0.1:{args.port}/"
    print(f"\n  Grand Couer CAD is running at {url}\n  Keep this window open. Press Ctrl+C to stop.\n")
    if not (args.no_browser or args.dev):
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":  # required: job workers are spawned processes on Windows
    main()

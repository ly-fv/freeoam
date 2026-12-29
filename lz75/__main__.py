from __future__ import annotations

import argparse

from .server import serve, DEFAULT_PORT, APP_NAME, __version__


def main() -> None:
    ap = argparse.ArgumentParser(prog="python -m lz75", description=f"{APP_NAME} v{__version__}")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help="本地服务端口 (默认 8757)")
    ap.add_argument("--no-browser", action="store_true", help="不要自动打开浏览器")
    args = ap.parse_args()
    serve(port=args.port, open_browser=not args.no_browser)


if __name__ == "__main__":
    main()

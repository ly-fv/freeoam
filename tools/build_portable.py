"""把驱动打包成不依赖 Python / 不依赖本地服务的单文件便携版 HTML。

用法:  python tools/build_portable.py  [--out dist/LZ75-Driver-Portable.html]

产物双击即可用桌面版 Chrome/Edge 打开，通过 WebHID 直接与键盘通信：
HTML + CSS + webhid.js + app.js + 布局数据 全部内联在一个文件里。
"""
from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from lz75 import __version__  # noqa: E402
from lz75 import layout  # noqa: E402

WEB = os.path.join(ROOT, "lz75", "web")

PORTABLE_CSS = """
.portable-badge {
  display: inline-block; margin-left: 8px; vertical-align: 2px;
  font-size: 11px; font-weight: 700; letter-spacing: .02em;
  color: #052019; background: linear-gradient(135deg, #3ee6c4, #55b6ff);
  border-radius: 999px; padding: 2px 8px;
}
#portable-hint {
  display: none; margin: 14px 26px 0; padding: 11px 16px; border-radius: 12px;
  background: rgba(78, 163, 255, .1); border: 1px solid rgba(78, 163, 255, .4);
  color: #cfe4ff; font-size: 13px; line-height: 1.6;
}
body.offline #portable-hint { display: block; }
#portable-hint b { color: #fff; }
"""


def read(name: str) -> str:
    with open(os.path.join(WEB, name), "r", encoding="utf-8") as f:
        return f.read()


def build(out_path: str) -> str:
    html = read("index.html")
    css = read("style.css")
    app_js = read("app.js")
    webhid_js = read("webhid.js")

    assert 'href="/static/style.css"' in html
    assert '<script src="/static/app.js"></script>' in html
    assert "</script>" not in app_js and "</script>" not in webhid_js, "JS 中不能出现 </script>"

    html = html.replace("<title>", "<title>")
    html = html.replace(
        '<link rel="stylesheet" href="/static/style.css">',
        "<style>\n" + css + PORTABLE_CSS + "\n</style>",
    )
    # 顶部便携版徽标 + 未连接时的引导条
    html = html.replace(
        "<h1>自由者 LZ75 磁轴键盘驱动</h1>",
        '<h1>自由者 LZ75 磁轴键盘驱动<span class="portable-badge">便携版 · 离线</span></h1>',
    )
    html = html.replace(
        "<main>",
        '<main>\n  <div id="portable-hint">'
        "<b>便携版（单文件离线驱动）</b>：所有逻辑都在本页面内通过 WebHID 直接与键盘通信，不需要 Python 或联网。"
        "请用桌面版 <b>Chrome / Edge</b> 打开，然后点击右上角的 <b>「连接键盘」</b>，"
        "在浏览器弹窗里选中 <b>LZ75（usage 0xFF1B）</b> 并允许访问。"
        "</div>",
        1,
    )

    pre = (
        "<script>\n"
        "window.LZ75_PORTABLE = true;\n"
        f"window.LZ75_APP = {json.dumps({'name': 'LZ75 驱动', 'version': __version__}, ensure_ascii=False)};\n"
        "window.LZ75_LAYOUT = " + json.dumps(layout.to_dict(), ensure_ascii=False, separators=(",", ":")) + ";\n"
        "</script>\n"
        "<script>\n// ---- webhid.js ----\n" + webhid_js + "\n</script>\n"
        "<script>\n// ---- app.js ----\n" + app_js + "\n</script>"
    )
    html = html.replace('<script src="/static/app.js"></script>', pre)
    html = html.replace(
        "<title>LZ75 驱动 · 自由者 LZ75 磁轴键盘</title>",
        "<title>LZ75 驱动（便携版）· 自由者 LZ75 磁轴键盘</title>",
    )

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    return out_path


LAUNCHER = r"""@echo off
chcp 65001 >nul
setlocal
set "HTML=%~dp0{html_name}"
set "BROWSER="
for %%B in ("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe") do (
  if not defined BROWSER if exist %%B set "BROWSER=%%~B"
)
if not defined BROWSER (
  echo 未找到 Edge 或 Chrome，将用系统默认浏览器打开...
  start "" "%HTML%"
  exit /b 0
)
set "URL=file:///%HTML:\=/%"
start "" "%BROWSER%" --app="%URL%" --window-size=1440,980
exit /b 0
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "dist", "LZ75-Driver-Portable.html"))
    args = ap.parse_args()
    out = build(args.out)
    size = os.path.getsize(out)
    # Windows 启动器：用 Edge/Chrome 的 --app 模式打开（无地址栏，像原生小应用）
    launcher = os.path.join(os.path.dirname(os.path.abspath(out)), "启动 LZ75 驱动.cmd")
    with open(launcher, "w", encoding="utf-8", newline="\r\n") as f:
        f.write(LAUNCHER.format(html_name=os.path.basename(out)))
    print(f"built {out}  ({size/1024:.1f} KB)  version {__version__}")
    print(f"launcher {launcher}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

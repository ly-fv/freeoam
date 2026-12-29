"""Local web server for the LZ75 driver UI (stdlib only)."""
from __future__ import annotations

import json
import os
import queue
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import urlparse

from . import __version__
from .constants import (TRAVEL_UNIT_MM, LIGHT_VALUES, DEFAULT_POLLING_KHZ, DEFAULT_DEBOUNCE)
from .device import Lz75Device, KeySetting, Lighting
from . import layout

WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
APP_NAME = "LZ75 驱动"
DEFAULT_PORT = 8757


class App:
    def __init__(self):
        self.lock = threading.RLock()
        self.dev: Optional[Lz75Device] = None
        self.connect_error: Optional[str] = None
        self.logs: list[dict] = []
        self.travel_seq = 0
        self.travel_events: list[dict] = []
        self.travel_state: dict[str, int] = {}
        self.monitoring = False
        self.calib = {"active": False, "state": None, "cells": [], "updated": 0.0}
        self._travel_dirty = 0.0

    # -- helpers ------------------------------------------------------------
    def log(self, msg: str, level: str = "info") -> None:
        self.logs.append({"t": time.strftime("%H:%M:%S"), "level": level, "msg": msg})
        if len(self.logs) > 200:
            del self.logs[:-200]

    def connect(self) -> bool:
        with self.lock:
            if self.dev is not None:
                return True
            try:
                dev = Lz75Device()
                dev.t.listeners.append(self._on_packet)
                dev.open()
                self.dev = dev
                self.connect_error = None
                self.log(f"已连接: {dev.info_.model}")
                return True
            except Exception as e:  # noqa
                self.connect_error = str(e)
                self.dev = None
                self.log(f"连接失败: {e}", "error")
                return False

    def ensure(self) -> Lz75Device:
        if self.dev is None or not self.dev.t.is_open:
            self.dev = None
            if not self.connect():
                raise RuntimeError(self.connect_error or "键盘未连接")
        return self.dev

    def disconnect(self) -> None:
        with self.lock:
            if self.dev is not None:
                try:
                    self.dev.close()
                except Exception:
                    pass
                self.dev = None
                self.log("已断开连接")

    def _on_packet(self, pkt: bytes) -> None:
        if len(pkt) < 10 or pkt[1] != 0x21:
            return
        sub = pkt[6]
        if pkt[5] == 3 and sub == 0x01:
            row, col, travel = pkt[7], pkt[8], pkt[9]
            self.travel_seq += 1
            ev = {"seq": self.travel_seq, "row": row, "col": col, "travel": travel,
                  "t": time.time()}
            self.travel_events.append(ev)
            if len(self.travel_events) > 6000:
                del self.travel_events[:2000]
            self.travel_state[f"{row},{col}"] = travel
        elif sub == 8 and pkt[5] >= 24:
            bm = pkt[8:30]
            cells = [[r, c] for c in range(22) for r in range(6) if bm[c] >> r & 1]
            self.calib = {"active": pkt[7] == 1, "state": pkt[7], "cells": cells,
                          "updated": time.time()}

    # -- snapshot -----------------------------------------------------------
    def snapshot(self) -> dict:
        with self.lock:
            if self.dev is None and not self.connect():
                return {"connected": False, "error": self.connect_error, "app": {"name": APP_NAME, "version": __version__}}
            dev = self.dev
            assert dev is not None
            t0 = time.time()
            info = dev.info_
            keys = {}
            for row in range(6):
                for col in range(22):
                    ks = dev.get_key(row, col, retries=2)
                    if ks.mode != 0xFF:
                        keys[f"{row},{col}"] = ks.__dict__
            snap = {
                "connected": True,
                "app": {"name": APP_NAME, "version": __version__},
                "info": info.as_dict(),
                "keys": keys,
                "lighting": {"key": dev.get_lighting("key").values},
                "light_modes": {"key": dev.light_modes("key")},
                "polling": dev.get_polling(),
                "debounce": dev.get_debounce(),
                "sleep": list(dev.get_sleep() or (0, 0)),
                "heartbeat": dev.heartbeat(timeout=0.4),
                "monitoring": self.monitoring,
                "calib": self.calib,
                "layout": layout.to_dict(),
                "logs": self.logs[-60:],
                "read_ms": int((time.time() - t0) * 1000),
            }
            return snap

    def backup(self) -> dict:
        snap = self.snapshot()
        if not snap.get("connected"):
            raise RuntimeError("键盘未连接")
        return {
            "format": "lz75-backup-v1",
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "device": snap["info"]["model"],
            "firmware": snap["info"]["firmware"],
            "keys": snap["keys"],
            "lighting": snap["lighting"],
            "light_modes": snap["light_modes"],
            "polling": snap["polling"],
            "debounce": snap["debounce"],
            "sleep": snap["sleep"],
        }

    def restore(self, data: dict) -> dict:
        if data.get("format") != "lz75-backup-v1":
            raise ValueError("不是有效的 LZ75 备份文件")
        with self.lock:
            dev = self.ensure()
            # group keys by identical setting
            groups: dict[tuple, list[tuple[int, int]]] = {}
            for cell_s, ks in data.get("keys", {}).items():
                r, c = [int(x) for x in cell_s.split(",")]
                st = (int(ks["mode"]), int(ks["actuation"]), int(ks["release"]),
                      int(ks["rt_press"]), int(ks["rt_release"]))
                groups.setdefault(st, []).append((r, c))
            n = 0
            for st, cells in groups.items():
                ok = dev.set_keys(cells, KeySetting(*st))
                if not ok:
                    raise RuntimeError("写入按键设置超时")
                n += len(cells)
            lk = data.get("lighting", {}).get("key")
            if lk:
                dev.set_lighting("key", Lighting(list(lk[:LIGHT_VALUES])))
            if data.get("polling") in (1, 2, 4, 8):
                dev.set_polling(data["polling"])
            if isinstance(data.get("debounce"), int):
                dev.set_debounce(max(0, min(6, data["debounce"])))
            sl = data.get("sleep")
            if isinstance(sl, (list, tuple)) and len(sl) == 2:
                dev.set_sleep(int(sl[0]), int(sl[1]))
            self.log(f"已从备份恢复 {n} 个按键设置")
            return {"ok": True, "keys": n}


# ---------------------------------------------------------------------------
APP: App = App()


class Handler(BaseHTTPRequestHandler):
    server_version = "LZ75Driver/" + __version__

    def log_message(self, fmt, *args):  # quiet
        pass

    # -- io helpers -----------------------------------------------------------
    def _send(self, code: int, body: bytes, ctype="application/json; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj: Any, code: int = 200):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    # -- routing ---------------------------------------------------------------
    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        try:
            if path == "/" or path == "/index.html":
                return self._static("index.html")
            if path.startswith("/static/"):
                return self._static(path[len("/static/"):])
            if path == "/api/state":
                return self._json(APP.snapshot())
            if path == "/api/travel":
                from urllib.parse import parse_qs
                since = int((parse_qs(u.query).get("since") or ["0"])[0])
                with APP.lock:
                    evs = [e for e in APP.travel_events if e["seq"] > since]
                    return self._json({"seq": APP.travel_seq, "events": evs,
                                       "state": APP.travel_state, "monitoring": APP.monitoring,
                                       "calib": APP.calib})
            if path == "/api/backup":
                data = APP.backup()
                body = json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8")
                return self._send(200, body, extra={
                    "Content-Disposition": 'attachment; filename="lz75-backup.json"'})
            if path == "/api/logs":
                return self._json({"logs": APP.logs[-80:]})
            if path == "/api/calibrate/progress":
                with APP.lock:
                    return self._json(APP.calib)
            return self._json({"error": "not found"}, 404)
        except Exception as e:  # noqa
            return self._json({"error": str(e)}, 500)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self._body()
            if path == "/api/connect":
                ok = APP.connect() if APP.dev is None else True
                return self._json({"ok": ok, "error": APP.connect_error})
            if path == "/api/disconnect":
                APP.disconnect()
                return self._json({"ok": True})
            if path == "/api/keys":
                with APP.lock:
                    dev = APP.ensure()
                    cells = [(int(c[0]), int(c[1])) for c in body["cells"]]
                    st = KeySetting(int(body["mode"]), int(body["actuation"]), int(body["release"]),
                                    int(body.get("rt_press", 0)), int(body.get("rt_release", 0)))
                    ok = dev.set_keys(cells, st)
                    if not ok:
                        raise RuntimeError("写入超时：键盘没有应答")
                    back = {}
                    for (r, c) in cells:
                        k = dev.get_key(r, c)
                        back[f"{r},{c}"] = k.__dict__
                    APP.log(f"写入 {len(cells)} 个键: 模式{st.mode} 触发{st.actuation/10:.1f}mm"
                            + (f" RT {st.rt_press/10:.1f}/{st.rt_release/10:.1f}mm" if st.mode in (12, 13) else ""))
                    return self._json({"ok": True, "keys": back})
            if path == "/api/keys/reset":
                with APP.lock:
                    dev = APP.ensure()
                    ok = dev.reset_all_keys()
                    if not ok:
                        raise RuntimeError("重置超时：键盘没有应答")
                    APP.log("已重置全部按键为出厂触发参数（校准基线会重新学习）", "warn")
                    return self._json({"ok": True})
            if path == "/api/settings/polling":
                with APP.lock:
                    dev = APP.ensure()
                    v = dev.set_polling(int(body["value"]))
                    APP.log(f"回报率 -> {v} kHz")
                    return self._json({"ok": v is not None, "value": v})
            if path == "/api/settings/debounce":
                with APP.lock:
                    dev = APP.ensure()
                    v = dev.set_debounce(int(body["value"]))
                    APP.log(f"去抖 -> {v}")
                    return self._json({"ok": v is not None, "value": v})
            if path == "/api/settings/sleep":
                with APP.lock:
                    dev = APP.ensure()
                    ok = dev.set_sleep(int(body["light_off"]), int(body["sleep"]))
                    APP.log(f"休眠设置 -> 关灯 {body['light_off']}s / 休眠 {body['sleep']}s")
                    return self._json({"ok": ok, "sleep": list(dev.get_sleep() or (0, 0))})
            if path == "/api/lighting":
                with APP.lock:
                    dev = APP.ensure()
                    zone = body.get("zone", "key")
                    app_key = f"lighting_{zone}"
                    if body.get("action") == "restore_default":
                        vals = body["values"][:LIGHT_VALUES]
                    else:
                        vals = [int(v) & 0xFF for v in body["values"][:LIGHT_VALUES]]
                    dev.set_lighting(zone, Lighting(list(vals)))
                    APP.log(f"灯光({zone}) -> {vals}")
                    return self._json({"ok": True, "values": dev.get_lighting(zone).values})
            if path == "/api/monitor":
                with APP.lock:
                    dev = APP.ensure()
                    if body.get("on"):
                        ok = dev.set_monitor(layout.EXPECTED_CELLS)
                        APP.monitoring = ok
                        if ok:
                            APP.travel_state.clear()
                    else:
                        dev.clear_monitor()
                        APP.monitoring = False
                        APP.travel_state.clear()
                        ok = True
                    return self._json({"ok": ok, "monitoring": APP.monitoring})
            if path == "/api/calibrate/key":
                with APP.lock:
                    dev = APP.ensure()
                    r, c = int(body["row"]), int(body["col"])
                    ok = dev.calibrate_key(r, c)
                    APP.log(f"单键校准 ({r},{c}) -> {'已开始' if ok else '无应答'}")
                    return self._json({"ok": ok})
            if path == "/api/calibrate/all":
                with APP.lock:
                    dev = APP.ensure()
                    action = body.get("action", "start")
                    if action == "start":
                        APP.calib = {"active": True, "state": 1, "cells": [], "updated": time.time()}
                        dev.t.send([0x21, 0, 0, 0, 0x18, 8, 0x00])
                        APP.log("开始全键校准：请把每个键按到底再松开", "warn")
                    else:
                        dev.t.send([0x21, 0, 0, 0, 0x18, 8, 0x01])
                        APP.log("已请求中止全键校准", "warn")
                    return self._json({"ok": True, "calib": APP.calib})
            if path == "/api/restore":
                res = APP.restore(body)
                return self._json(res)
            return self._json({"error": "not found"}, 404)
        except Exception as e:  # noqa
            APP.log(f"操作失败: {e}", "error")
            return self._json({"error": str(e)}, 400)

    # -- static -----------------------------------------------------------------
    def _static(self, name: str):
        name = os.path.normpath(name).replace("\\", "/")
        if name.startswith("..") or "/.." in name:
            return self._json({"error": "bad path"}, 400)
        full = os.path.join(WEB_DIR, name)
        if not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".json": "application/json; charset=utf-8",
        }.get(os.path.splitext(name)[1].lower(), "application/octet-stream")
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype=ctype)


def serve(port: int = DEFAULT_PORT, open_browser: bool = True, host: str = "127.0.0.1"):
    APP.connect()
    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.daemon_threads = True
    url = f"http://{host}:{port}/"
    print(f"{APP_NAME} v{__version__}  ->  {url}   (Ctrl+C 退出)")
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        APP.disconnect()
        httpd.server_close()

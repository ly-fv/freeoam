"""Interactive helper: confirm the physical key -> matrix cell mapping.

Run this with the keyboard connected, then press every key on the LZ75 once
(any order).  The script listens to the keyboard's live travel notifications
and records which matrix cells actually respond.  Ctrl+C (or Enter) ends the
capture early; it also stops by itself after --seconds.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from lz75.device import Lz75Device  # noqa: E402
from lz75.layout import EXPECTED_CELLS, BY_CELL, BY_ID  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lz75", "learned_layout.json")


def main() -> int:
    ap = argparse.ArgumentParser(description="采集 LZ75 实际按键矩阵")
    ap.add_argument("--seconds", type=float, default=150.0, help="最长采集时间（秒）")
    ap.add_argument("--no-notepad", action="store_true", help="不要自动打开记事本")
    args = ap.parse_args()

    dev = Lz75Device().open()
    info = dev.info_
    print(f"设备: {info.model}  固件 {info.firmware}  编译 {info.build_date}")
    print(f"即将监听按键。请把键盘上每一个键都按一次（共 82 个），顺序随意。")
    print(f"最多监听 {args.seconds:.0f} 秒；找齐 82 个键会自动结束，也可按 Ctrl+C 提前结束。\n")

    seen: dict[tuple[int, int], int] = {}
    unknown_lines: list[str] = []
    done = threading.Event()

    if not args.no_notepad and os.name == "nt":
        try:
            import subprocess
            subprocess.Popen(["notepad.exe"])
        except Exception:
            pass
        time.sleep(0.8)

    def on_travel(row: int, col: int, travel: int) -> None:
        cell = (row, col)
        if cell not in seen:
            seen[cell] = travel
            k = BY_CELL.get(cell)
            tag = f"{k.id:>9s}" if k else "  (未知格)"
            print(f"  [{len(seen):2d}/82] 矩阵 ({row},{col}) {tag}  行程={travel/10:.1f}mm", flush=True)
            if len(seen) >= len(EXPECTED_CELLS) and EXPECTED_CELLS.issubset(seen):
                print("已覆盖全部 82 个按键！", flush=True)
                done.set()
        else:
            seen[cell] = max(seen[cell], travel)

    def watch(pkt: bytes) -> None:
        if pkt[1] == 0x21 and pkt[5] == 0x03 and pkt[6] == 0x01:
            on_travel(pkt[7], pkt[8], pkt[9])
        elif pkt[1] == 0x21 and pkt[6] not in (0, 1, 5):
            if len(unknown_lines) < 10:
                unknown_lines.append(pkt[:16].hex(" "))

    dev.t.listeners.append(watch)

    if not dev.set_monitor(list(EXPECTED_CELLS)):
        print("警告: 启用行程监听没有得到应答", file=sys.stderr)
    # also monitor every cell, not only expected ones, to catch surprises
    dev.set_monitor([(r, c) for r in range(6) for c in range(22)])

    t0 = time.time()
    try:
        while not done.is_set() and time.time() - t0 < args.seconds:
            time.sleep(0.05)
            if len(seen) >= len(EXPECTED_CELLS) and EXPECTED_CELLS.issubset(seen):
                time.sleep(0.2)
                break
    except KeyboardInterrupt:
        pass

    try:
        dev.clear_monitor()
    except Exception:
        pass
    dev.close()

    found = set(seen)
    missing = sorted(EXPECTED_CELLS - found)
    extra = sorted(found - EXPECTED_CELLS)
    print("\n================ 采集结果 ================")
    print(f"实际响应格数: {len(found)} / 期望 82")
    if missing:
        print("未触发的期望格: " + ", ".join(f"({r},{c}) {BY_CELL[(r, c)].id}" for r, c in missing))
    if extra:
        print("期望之外却响应的格: " + ", ".join(f"({r},{c})" for r, c in extra))
    if unknown_lines:
        print("其它 0x21 包(调试):")
        for l in unknown_lines:
            print("   ", l)
    if not missing and not extra:
        print("完美：82 个按键与默认键位表推导的矩阵完全一致。")

    data = {
        "captured_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "device": info.model,
        "firmware": info.firmware,
        "expected": sorted([list(c) for c in EXPECTED_CELLS]),
        "found": sorted([list(c) for c in found]),
        "missing": [list(c) for c in missing],
        "extra": [list(c) for c in extra],
        "max_travel": {f"{r},{c}": v for (r, c), v in sorted(seen.items())},
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print(f"\n结果已保存到 {OUT}")
    return 0 if not missing and not extra else 2


if __name__ == "__main__":
    raise SystemExit(main())

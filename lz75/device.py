"""High level device model for the LZ75 magnetic keyboard."""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, asdict, field
from typing import Callable, Iterable, Optional

from .constants import *
from .transport import Transport, ProtocolTimeout


@dataclass
class KeySetting:
    """Per-key HE parameters, raw units (0.1 mm)."""
    mode: int = HE_MODE_NORMAL       # 0 normal, 1 separate, 12 RT, 13 RT + separate exit
    actuation: int = 18              # press / trigger travel
    release: int = 18                # release point (mode 1) / RT exit point (mode 13)
    rt_press: int = 0                # RT press sensitivity (raw)
    rt_release: int = 0              # RT release sensitivity (raw)

    def to_bytes(self) -> bytes:
        return bytes([self.mode & 0xFF, self.actuation & 0xFF, self.release & 0xFF,
                      self.rt_press & 0xFF, self.rt_release & 0xFF])

    @classmethod
    def from_bytes(cls, b: bytes) -> "KeySetting":
        return cls(mode=b[0], actuation=b[1], release=b[2], rt_press=b[3], rt_release=b[4])


@dataclass
class DeviceInfo:
    model: str = ""
    mcu: str = ""
    bootloader: str = ""
    kind: str = ""
    customer: str = ""
    product: str = ""
    firmware: str = ""
    build_date: str = ""
    serial: str = ""
    max_travel: int = 36             # raw units (0.1mm)
    fn_mask: bytes = b""
    calibrated: Optional[bool] = None
    win_locked: Optional[bool] = None

    def as_dict(self):
        d = asdict(self)
        d["fn_mask"] = self.fn_mask.hex()
        return d


@dataclass
class Lighting:
    """Raw 12-byte lighting block (values as stored by the firmware)."""
    values: list = field(default_factory=lambda: [0] * LIGHT_VALUES)

    @classmethod
    def from_bytes(cls, b: bytes) -> "Lighting":
        return cls(list(b[:LIGHT_VALUES]))

    def to_bytes(self) -> bytes:
        return bytes(self.values[:LIGHT_VALUES])

    def as_dict(self):
        return {"values": list(self.values)}


def _bitmap(cells: Iterable[tuple[int, int]]) -> bytearray:
    bm = bytearray(MATRIX_BYTES)
    for row, col in cells:
        if not (0 <= row < MATRIX_ROWS and 0 <= col < MATRIX_COLS):
            raise ValueError(f"matrix cell out of range: {row},{col}")
        bm[col] |= 1 << row
    return bm


def _is(pkt: bytes, cmd: int, sub: Optional[int] = None) -> bool:
    if len(pkt) < 7 or pkt[1] != cmd:
        return False
    if sub is not None and pkt[6] != sub:
        return False
    return True


class Lz75Device:
    def __init__(self, transport: Optional[Transport] = None):
        self.t = transport or Transport()
        self.info_ = DeviceInfo()
        self._travel_cb: list[Callable[[int, int, int], None]] = []
        self._lock = threading.RLock()

    # -- connection ----------------------------------------------------------
    def open(self) -> "Lz75Device":
        self.t.open()
        self.t.listeners.append(self._dispatch)
        # drain
        time.sleep(0.05)
        self.read_info()
        return self

    def close(self) -> None:
        try:
            self.clear_monitor()
        except Exception:
            pass
        self.t.close()

    def __enter__(self):
        return self.open()

    def __exit__(self, *exc):
        self.close()

    def _dispatch(self, pkt: bytes) -> None:
        # live travel notification: 01 21 00 00 00 03 01 row col travel
        if len(pkt) >= 10 and pkt[1] == CMD_HE and pkt[5] == 3 and pkt[6] == HE_TRAVEL_NOTIFY:
            row, col, travel = pkt[7], pkt[8], pkt[9]
            for cb in list(self._travel_cb):
                try:
                    cb(row, col, travel)
                except Exception:
                    pass

    def on_travel(self, cb: Optional[Callable[[int, int, int], None]]) -> None:
        if cb is None:
            self._travel_cb.clear()
        else:
            self._travel_cb.append(cb)

    # -- primitive requests ---------------------------------------------------
    def _req(self, payload, cmd, sub=None, timeout=0.6):
        return self.t.request(payload, lambda p: _is(p, cmd, sub), timeout=timeout)

    # -- status & info ----------------------------------------------------------
    def heartbeat(self, timeout=0.5):
        p = self._req([CMD_HEARTBEAT, 0x01], CMD_HEARTBEAT, timeout=timeout)
        if not p:
            return None
        return {
            "raw": p[:21].hex(" "),
            "win_locked": bool(p[6]),
            "connection": p[11] if len(p) > 11 else 0,
            "calibrated": bool(p[20]) if len(p) > 20 else None,
        }

    def read_info(self) -> DeviceInfo:
        info = DeviceInfo()
        pkts = self.t.request_packets([CMD_DEVICE_INFO], lambda p: _is(p, CMD_DEVICE_INFO), 2,
                                       timeout=1.0, gap=0.25)
        for p in pkts:
            idx = p[4]
            ln = p[5]
            text = bytes(p[6:6 + ln]).split(b"\x00")[0].decode("ascii", "replace")
            if idx == 0:
                info.model = text
                parts = text.split(",")
                if len(parts) >= 6:
                    info.mcu, info.bootloader, info.kind, info.customer = parts[0:4]
                    info.product = parts[4]
                    info.firmware = ",".join(parts[5:])
            elif idx == 1:
                info.build_date = text
        p = self._req([CMD_SERIAL], CMD_SERIAL)
        if p and p[5] > 0:
            info.serial = bytes(p[6:6 + p[5]]).split(b"\x00")[0].decode("ascii", "replace").strip()
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_MAX_TRAVEL], CMD_HE, HE_MAX_TRAVEL)
        if p and len(p) > 7:
            info.max_travel = p[7]
        p = self._req([CMD_FN_MASK], CMD_FN_MASK)
        if p and p[5] > 0:
            info.fn_mask = bytes(p[6:6 + p[5]])
        hb = self.heartbeat()
        if hb:
            info.calibrated = hb["calibrated"]
            info.win_locked = hb["win_locked"]
        self.info_ = info
        return info

    # -- HE per-key settings ---------------------------------------------------
    def get_key(self, row: int, col: int, retries: int = 3) -> KeySetting:
        for _ in range(retries):
            p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_QUERY_KEY, row, col], CMD_HE, HE_QUERY_KEY)
            if p and len(p) >= 12 and p[7] != 0xFF:
                return KeySetting(mode=p[7], actuation=p[8], release=p[9], rt_press=p[10], rt_release=p[11])
        return KeySetting(mode=0xFF, actuation=0xFF, release=0xFF, rt_press=0xFF, rt_release=0xFF)

    def set_keys(self, cells: Iterable[tuple[int, int]], setting: KeySetting, timeout=0.8) -> bool:
        cells = list(cells)
        if not cells:
            return True
        payload = [CMD_HE, 0, 0, 0, 0x18, setting.mode] + list(_bitmap(cells)) + \
                  [setting.actuation, setting.release, setting.rt_press, setting.rt_release]
        p = self._req(payload, CMD_HE, 0, timeout=timeout)
        return p is not None

    def reset_all_keys(self, timeout=1.0) -> bool:
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_RESET_ALL_KEYS], CMD_HE, 0, timeout=timeout)
        return p is not None

    def calibrate_key(self, row: int, col: int, timeout=0.8) -> bool:
        """Start single-key calibration (re-learns the rest baseline of that key)."""
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_CALIBRATE_KEY, row, col], CMD_HE, HE_CALIBRATE_KEY,
                      timeout=timeout)
        return p is not None

    def start_calibrate_all(self) -> None:
        """All-key calibration; progress packets arrive as 0x21 sub8 and are handled by listeners."""
        self.t.send([CMD_HE, 0, 0, 0, 0x18, HE_CALIBRATE_ALL, 0x00])

    def abort_calibrate_all(self) -> None:
        self.t.send([CMD_HE, 0, 0, 0, 0x18, HE_CALIBRATE_ALL, 0x01])

    def set_monitor(self, cells: Iterable[tuple[int, int]]) -> bool:
        payload = [CMD_HE, 0, 0, 0, 0x18, HE_MONITOR_SET] + list(_bitmap(cells))
        p = self._req(payload, CMD_HE, 0)
        return p is not None

    def clear_monitor(self) -> bool:
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_MONITOR_CLEAR], CMD_HE, 0)
        return p is not None

    # -- polling / debounce ---------------------------------------------------
    def get_polling(self) -> Optional[int]:
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_POLLING, 0], CMD_HE, HE_POLLING)
        return p[7] if p and len(p) > 7 else None

    def set_polling(self, khz: int) -> Optional[int]:
        if khz not in (1, 2, 4, 8):
            raise ValueError("polling must be 1/2/4/8 kHz")
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_POLLING, 1, khz], CMD_HE, HE_POLLING, timeout=1.0)
        return p[7] if p and len(p) > 7 else None

    def get_debounce(self) -> Optional[int]:
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_DEBOUNCE, 0], CMD_HE, HE_DEBOUNCE)
        return p[7] if p and len(p) > 7 else None

    def set_debounce(self, value: int) -> Optional[int]:
        if not (0 <= value <= 6):
            raise ValueError("debounce must be 0..6")
        p = self._req([CMD_HE, 0, 0, 0, 0x18, HE_DEBOUNCE, 1, value], CMD_HE, HE_DEBOUNCE, timeout=1.0)
        return p[7] if p and len(p) > 7 else None

    # -- lighting ------------------------------------------------------------
    def get_lighting(self, zone: str = "key") -> Lighting:
        cmd = CMD_KEY_LIGHT if zone == "key" else CMD_SIDE_LIGHT
        p = self._req([cmd, 0x01], cmd)
        if not p:
            return Lighting()
        return Lighting.from_bytes(bytes(p[6:6 + LIGHT_VALUES]))

    def set_lighting(self, zone: str, lighting: Lighting) -> bool:
        cmd = CMD_KEY_LIGHT if zone == "key" else CMD_SIDE_LIGHT
        payload = [cmd, 0, 0, 0, 0x0E] + list(lighting.to_bytes())
        self.t.send(payload)
        time.sleep(0.05)
        return True

    def light_modes(self, zone: str = "key") -> list[int]:
        cmd = CMD_LIGHT_MODES if zone == "key" else CMD_SIDE_LIGHT_MODES
        p = self._req([cmd, 0x01], cmd)
        if not p:
            return []
        data = p[6:6 + p[5]]
        modes = []
        i = 0
        while i < len(data):
            if i + 1 < len(data) and data[i] == 0xA5 and data[i + 1] == 0x5A:
                break
            modes.append(data[i])
            i += 1
        return modes

    # -- sleep ---------------------------------------------------------------
    def get_sleep(self) -> Optional[tuple[int, int]]:
        """Returns (light_off_seconds, sleep_seconds)."""
        p = self._req([CMD_LOCK_SLEEP_RESET, 0x02], CMD_LOCK_SLEEP_RESET)
        if not p or len(p) < 13:
            return None
        light_off = p[10]
        sleep = (p[11] << 8) | p[12]
        return light_off, sleep

    def set_sleep(self, light_off_s: int, sleep_s: int) -> bool:
        """LZ75 firmware V1_11_06 layout: [9]=light-off (u8), [10..11]=sleep (BE16)."""
        if not (0 <= light_off_s <= 255) or not (0 <= sleep_s <= 0xFFFF):
            raise ValueError("sleep values out of range")
        payload = [CMD_LOCK_SLEEP_RESET, 0x01, 0, 0, 0, 0, 0, 0, 0,
                   light_off_s & 0xFF, (sleep_s >> 8) & 0xFF, sleep_s & 0xFF, 0]
        p = self._req(payload, CMD_LOCK_SLEEP_RESET, timeout=0.8)
        return p is not None

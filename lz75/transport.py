"""HID transport for the LZ75 vendor interface.

One background reader thread keeps draining interrupt-IN reports; requests are
matched against incoming packets with a predicate.  A heartbeat (0x01) is sent
every second because the firmware treats ~1.5 s of silence as "driver gone"
and then stops live travel notifications.
"""
from __future__ import annotations

import threading
import time
from typing import Callable, Iterable, Optional

import hid

from .constants import VID, PID, USAGE_PAGE, REPORT_ID, REPORT_LEN, PAYLOAD_LEN


class DeviceNotFound(RuntimeError):
    pass


class ProtocolTimeout(TimeoutError):
    pass


def _hex(pkt: Iterable[int]) -> str:
    return " ".join(f"{b:02x}" for b in pkt)


class Transport:
    """Low level packet transport with async reader + heartbeat."""

    def __init__(self, vid: int = VID, pid: int = PID, usage_page: int = USAGE_PAGE):
        self.vid, self.pid, self.usage_page = vid, pid, usage_page
        self._dev: Optional[hid.device] = None
        self._path: Optional[bytes] = None
        self._pkt_seq = 0
        self._inbox: list[tuple[int, bytes]] = []
        self._cond = threading.Condition()
        self._send_lock = threading.Lock()
        self._wlock = threading.Lock()
        self._running = False
        self._reader: Optional[threading.Thread] = None
        self._hb: Optional[threading.Thread] = None
        self.listeners: list[Callable[[bytes], None]] = []
        self.last_heartbeat = 0.0

    # -- lifecycle ---------------------------------------------------------
    def open(self) -> None:
        for d in hid.enumerate(self.vid, self.pid):
            if d.get("usage_page") == self.usage_page:
                self._path = d["path"]
                break
        else:
            raise DeviceNotFound(
                f"未找到 LZ75 配置接口 (VID {self.vid:04x}:PID {self.pid:04x}, usage page {self.usage_page:#x})。"
                " 请确认键盘已通过数据线连接，且没有其它驱动软件占用。"
            )
        dev = hid.device()
        dev.open_path(self._path)
        dev.set_nonblocking(1)
        self._dev = dev
        self._running = True
        self._reader = threading.Thread(target=self._read_loop, name="lz75-reader", daemon=True)
        self._reader.start()
        self._hb = threading.Thread(target=self._hb_loop, name="lz75-hb", daemon=True)
        self._hb.start()

    def close(self) -> None:
        self._running = False
        with self._cond:
            self._cond.notify_all()
        time.sleep(0.03)
        try:
            if self._dev is not None:
                self._dev.close()
        except Exception:
            pass
        self._dev = None

    @property
    def is_open(self) -> bool:
        return self._dev is not None and self._running

    # -- background loops ----------------------------------------------------
    def _read_loop(self) -> None:
        dev = self._dev
        while self._running and dev is not None:
            try:
                data = dev.read(REPORT_LEN)
            except Exception:
                data = None
            if not data:
                time.sleep(0.001)
                continue
            pkt = bytes(data)
            if len(pkt) < 6:
                continue
            with self._cond:
                self._pkt_seq += 1
                self._inbox.append((self._pkt_seq, pkt))
                if len(self._inbox) > 4096:
                    del self._inbox[:1024]
                self._cond.notify_all()
            for cb in list(self.listeners):
                try:
                    cb(pkt)
                except Exception:
                    pass

    def _hb_loop(self) -> None:
        while self._running:
            try:
                self.write([0x01, 0x01], heartbeat=True)
            except Exception:
                pass
            for _ in range(10):
                if not self._running:
                    return
                time.sleep(0.1)

    # -- io ---------------------------------------------------------------
    def write(self, payload: Iterable[int], heartbeat: bool = False) -> int:
        body = bytes(payload)[:PAYLOAD_LEN].ljust(PAYLOAD_LEN, b"\x00")
        frame = bytes([REPORT_ID]) + body
        with self._wlock:
            dev = self._dev
            if dev is None:
                raise RuntimeError("device not open")
            n = dev.write(frame)
        return n

    def send(self, payload: Iterable[int]) -> int:
        n = self.write(payload)
        if n < 0:
            raise IOError("HID write failed (vendor interface busy?)")
        return n

    def mark(self) -> int:
        with self._cond:
            return self._pkt_seq

    def wait_for(self, pred: Callable[[bytes], bool], timeout: float = 0.6,
                 since: Optional[int] = None, stop_on=None) -> Optional[bytes]:
        """Wait for the first packet after `since` satisfying pred."""
        deadline = time.time() + timeout
        cursor = self.mark() if since is None else since
        with self._cond:
            while True:
                for seq, pkt in self._inbox:
                    if seq > cursor and pred(pkt):
                        return pkt
                if stop_on is not None and stop_on():
                    return None
                remaining = deadline - time.time()
                if remaining <= 0:
                    return None
                self._cond.wait(min(remaining, 0.05))

    def collect(self, pred: Callable[[bytes], bool], count: int, timeout: float = 0.8,
                since: Optional[int] = None, gap: float = 0.15) -> list[bytes]:
        """Collect up to `count` packets satisfying pred; stop after `gap` of silence."""
        cursor = self.mark() if since is None else since
        out: list[bytes] = []
        deadline = time.time() + timeout
        last = time.time()
        while time.time() < deadline and len(out) < count:
            with self._cond:
                fresh = [pkt for seq, pkt in self._inbox if seq > cursor and pred(pkt)]
                if fresh:
                    for pkt in fresh[: count - len(out)]:
                        out.append(pkt)
                    cursor = self._inbox[-1][0] if self._inbox else cursor
                    last = time.time()
                if out and time.time() - last > gap:
                    break
                remaining = deadline - time.time()
                if remaining <= 0:
                    break
                self._cond.wait(min(remaining, 0.03))
        return out

    def request(self, payload: Iterable[int], pred: Callable[[bytes], bool],
                timeout: float = 0.6) -> Optional[bytes]:
        with self._send_lock:
            since = self.mark()
            self.send(payload)
            return self.wait_for(pred, timeout=timeout, since=since)

    def request_packets(self, payload: Iterable[int], pred: Callable[[bytes], bool],
                        count: int, timeout: float = 0.9, gap: float = 0.2) -> list[bytes]:
        with self._send_lock:
            since = self.mark()
            self.send(payload)
            return self.collect(pred, count, timeout=timeout, since=since, gap=gap)

    def __enter__(self):
        self.open()
        return self

    def __exit__(self, *exc):
        self.close()

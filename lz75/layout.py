"""Physical layout + matrix mapping for the LZ75 (82-key, 75%).

Coordinates: x/y in key units (1u = one normal key), width w, height h.
Matrix cells are (row 0..5, col 0..21) as used by the firmware.
The mapping was derived from the factory default key table (0x10) and is
verified against real key presses by tools/learn_layout.py.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Optional

from .constants import MATRIX_ROWS, MATRIX_COLS


@dataclass(frozen=True)
class KeyDef:
    id: str
    label: str
    usage: int
    row: int
    col: int
    x: float
    y: float
    w: float = 1.0
    h: float = 1.0

    @property
    def cell(self) -> tuple[int, int]:
        return (self.row, self.col)

    def as_dict(self):
        return asdict(self)


def _k(id, label, usage, row, col, x, y, w=1.0, h=1.0) -> KeyDef:
    return KeyDef(id, label, usage, row, col, x, y, w, h)


_ROWS = [
    # ---------------- F row (matrix row 0) ----------------
    [("Esc", "Esc", 0x29, 0, 0, 0.0), ("F1", "F1", 0x3A, 0, 2, 1.25), ("F2", "F2", 0x3B, 0, 3, 2.25),
     ("F3", "F3", 0x3C, 0, 4, 3.25), ("F4", "F4", 0x3D, 0, 5, 4.25), ("F5", "F5", 0x3E, 0, 7, 5.75),
     ("F6", "F6", 0x3F, 0, 8, 6.75), ("F7", "F7", 0x40, 0, 9, 7.75), ("F8", "F8", 0x41, 0, 10, 8.75),
     ("F9", "F9", 0x42, 0, 11, 9.75), ("F10", "F10", 0x43, 0, 12, 10.75), ("F11", "F11", 0x44, 0, 13, 11.75),
     ("F12", "F12", 0x45, 0, 14, 12.75), ("Del", "Del", 0x4C, 0, 15, 15.25)],
    # ---------------- number row (matrix row 1) ----------------
    [("Grave", "` ~", 0x35, 1, 0, 0.0), ("1", "1", 0x1E, 1, 1, 1.0), ("2", "2", 0x1F, 1, 2, 2.0),
     ("3", "3", 0x20, 1, 3, 3.0), ("4", "4", 0x21, 1, 4, 4.0), ("5", "5", 0x22, 1, 5, 5.0),
     ("6", "6", 0x23, 1, 6, 6.0), ("7", "7", 0x24, 1, 7, 7.0), ("8", "8", 0x25, 1, 8, 8.0),
     ("9", "9", 0x26, 1, 9, 9.0), ("0", "0", 0x27, 1, 10, 10.0), ("Minus", "- _", 0x2D, 1, 11, 11.0),
     ("Equal", "= +", 0x2E, 1, 12, 12.0), ("Bksp", "Back", 0x2A, 1, 14, 13.0, 2.0),
     ("Home", "Home", 0x4A, 1, 15, 15.25)],
    # ---------------- QWERTY row (matrix row 2) ----------------
    [("Tab", "Tab", 0x2B, 2, 0, 0.0, 1.5), ("Q", "Q", 0x14, 2, 1, 1.5), ("W", "W", 0x1A, 2, 2, 2.5),
     ("E", "E", 0x08, 2, 3, 3.5), ("R", "R", 0x15, 2, 4, 4.5), ("T", "T", 0x17, 2, 5, 5.5),
     ("Y", "Y", 0x1C, 2, 6, 6.5), ("U", "U", 0x18, 2, 7, 7.5), ("I", "I", 0x0C, 2, 8, 8.5),
     ("O", "O", 0x12, 2, 9, 9.5), ("P", "P", 0x13, 2, 10, 10.5), ("LBracket", "[ {", 0x2F, 2, 11, 11.5),
     ("RBracket", "] }", 0x30, 2, 12, 12.5), ("Backslash", "\\ |", 0x31, 2, 14, 13.5, 1.5),
     ("PgUp", "PgUp", 0x4B, 2, 15, 15.25)],
    # ---------------- home row (matrix row 3) ----------------
    [("Caps", "Caps", 0x39, 3, 0, 0.0, 1.75), ("A", "A", 0x04, 3, 2, 1.75), ("S", "S", 0x16, 3, 3, 2.75),
     ("D", "D", 0x07, 3, 4, 3.75), ("F", "F", 0x09, 3, 5, 4.75), ("G", "G", 0x0A, 3, 6, 5.75),
     ("H", "H", 0x0B, 3, 7, 6.75), ("J", "J", 0x0D, 3, 8, 7.75), ("K", "K", 0x0E, 3, 9, 8.75),
     ("L", "L", 0x0F, 3, 10, 9.75), ("Semicolon", "; :", 0x33, 3, 11, 10.75),
     ("Quote", "' \"", 0x34, 3, 12, 11.75), ("Enter", "Enter", 0x28, 3, 14, 12.75, 2.25),
     ("PgDn", "PgDn", 0x4E, 3, 15, 15.25)],
    # ---------------- shift row (matrix row 4) ----------------
    [("LShift", "Shift", 0xE1, 4, 0, 0.0, 2.25), ("Z", "Z", 0x1D, 4, 2, 2.25), ("X", "X", 0x1B, 4, 3, 3.25),
     ("C", "C", 0x06, 4, 4, 4.25), ("V", "V", 0x19, 4, 5, 5.25), ("B", "B", 0x05, 4, 6, 6.25),
     ("N", "N", 0x11, 4, 7, 7.25), ("M", "M", 0x10, 4, 8, 8.25), ("Comma", ", <", 0x36, 4, 9, 9.25),
     ("Period", ". >", 0x37, 4, 10, 10.25), ("Slash", "/ ?", 0x38, 4, 11, 11.25),
     ("RShift", "Shift", 0xE5, 4, 13, 12.25, 1.75), ("Up", "▲", 0x52, 4, 14, 14.25),
     ("End", "End", 0x4D, 4, 15, 15.25)],
    # ---------------- bottom row (matrix row 5) ----------------
    [("LCtrl", "Ctrl", 0xE0, 5, 0, 0.0, 1.25), ("LWin", "Win", 0xE3, 5, 1, 1.25, 1.25),
     ("LAlt", "Alt", 0xE2, 5, 2, 2.5, 1.25), ("Space", "", 0x2C, 5, 6, 3.75, 5.75),
     ("RAlt", "Alt", 0xE6, 5, 10, 9.5, 1.25), ("Fn", "Fn", 0xFA, 5, 11, 10.75, 1.25),
     ("RCtrl", "Ctrl", 0xE4, 5, 12, 12.0, 1.25), ("Left", "◄", 0x50, 5, 13, 13.25),
     ("Down", "▼", 0x51, 5, 14, 14.25), ("Right", "►", 0x4F, 5, 15, 15.25)],
]

_ROW_Y = [0.0, 1.25, 2.25, 3.25, 4.25, 5.25]

KEYS: list[KeyDef] = []
for _r, _row in enumerate(_ROWS):
    for _item in _row:
        kid, label, usage, row, col, x = _item[:6]
        w = _item[6] if len(_item) > 6 else 1.0
        KEYS.append(_k(kid, label, usage, row, col, x, _ROW_Y[_r], w, 1.0))

BY_ID: dict[str, KeyDef] = {k.id: k for k in KEYS}
BY_CELL: dict[tuple[int, int], KeyDef] = {k.cell: k for k in KEYS}
BY_USAGE: dict[int, KeyDef] = {}
for _k in KEYS:
    BY_USAGE.setdefault(_k.usage, _k)

EXPECTED_CELLS: frozenset[tuple[int, int]] = frozenset(k.cell for k in KEYS)

BOARD_W = 16.25
BOARD_H = 6.25


def key_at(row: int, col: int) -> Optional[KeyDef]:
    return BY_CELL.get((row, col))


def to_dict() -> dict:
    return {
        "name": "LZ75",
        "keys": 82,
        "width": BOARD_W,
        "height": BOARD_H,
        "matrix": [MATRIX_ROWS, MATRIX_COLS],
        "keys_def": [k.as_dict() for k in KEYS],
    }

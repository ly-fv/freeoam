"""LZ75 (自由者 LZ75 磁轴键盘) driver package.

Reverse-engineered HID protocol for the Nuvoton M484 / witmodSdk platform:
VID 0x0416, PID 0x7401, vendor HID interface (usage page 0xFF1B, usage 0x91),
report id 0x01, 63-byte payloads both directions.
"""

__version__ = "0.1.0"

from .constants import VID, PID, USAGE_PAGE  # noqa: F401

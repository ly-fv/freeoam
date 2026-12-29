"""Protocol constants for the LZ75 magnetic keyboard."""

VID = 0x0416
PID = 0x7401
BOOTLOADER_PID = 0x3F01
USAGE_PAGE = 0xFF1B
USAGE = 0x91
REPORT_ID = 0x01
REPORT_LEN = 64          # report id + 63 payload bytes
PAYLOAD_LEN = 63

MATRIX_ROWS = 6
MATRIX_COLS = 22
MATRIX_BYTES = 22        # bitmap: byte[col], bit[row]

# ---- wire commands (b[1]) ------------------------------------------------
CMD_HEARTBEAT = 0x01
CMD_SIDE_LIGHT_MODES = 0x02
CMD_KEY_LIGHT = 0x07
CMD_SIDE_LIGHT = 0x08
CMD_CUSTOM_RGB = 0x09
CMD_LIGHT_MODES = 0x0A
CMD_BOOTLOADER = 0x0B
CMD_FW_WRITE = 0x0C
CMD_DEVICE_INFO = 0x0D
CMD_FN_MASK = 0x0E
CMD_REALTIME_RGB = 0x0F
CMD_DEFAULT_KEYMAP = 0x10
CMD_LOCK_SLEEP_RESET = 0x14
CMD_SERIAL = 0x15
CMD_LIGHT_SYNC = 0x17
CMD_KEYMAP = 0x18
CMD_MACRO = 0x19
CMD_HE = 0x21
CMD_ADV_KEY = 0x22
CMD_RAW_ADC = 0x23
CMD_SOCD = 0x24

# ---- 0x21 (HE settings) subcommands; b[6] --------------------------------
# Values 0, 1, 12, 13 are trigger modes AND the write subcommand.
HE_MODE_NORMAL = 0
HE_MODE_SEPARATE = 1
HE_MODE_RT = 12
HE_MODE_RT_SEPARATE = 13

HE_MONITOR_SET = 2
HE_MONITOR_CLEAR = 3
HE_MAX_TRAVEL = 4
HE_QUERY_KEY = 5
HE_RESET_ALL_KEYS = 6
HE_CALIBRATE_KEY = 7
HE_CALIBRATE_ALL = 8
HE_POLLING = 9
HE_DEBOUNCE = 10
HE_TRAVEL_NOTIFY = 1

# Travel unit: 0.1 mm per raw step.
TRAVEL_UNIT_MM = 0.1
DEFAULT_POLLING_KHZ = 8
DEFAULT_DEBOUNCE = 3

# 0x07 lighting response/set field count
LIGHT_VALUES = 12

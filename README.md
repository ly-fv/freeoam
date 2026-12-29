# LZ75 驱动（freeoam）

自由者 LZ75 磁轴键盘（`0416:7401`，82 键 75% 配列）的非官方驱动：
反向工程其 HID 配置协议后实现的本地驱动，用来调每一颗磁轴的触发行程、Rapid Trigger、校准、灯光与灯效，并支持备份/恢复。

> 与厂商无关，仅写入配置，不刷写固件。

两种形态，功能一致：

| 版本 | 形态 | 运行依赖 |
|---|---|---|
| **便携版（推荐日常用）** | 单个 HTML 文件 `dist/LZ75-Driver-Portable.html`（约 88 KB）+ `启动 LZ75 驱动.cmd` | 桌面版 Chrome / Edge（WebHID）；**不需要 Python、不需要安装、不需要联网** |
| Python 版 | `python -m lz75` 启动本地服务 + 浏览器界面 | Python 3.10+ 与 `hidapi` |

## 一、便携版（无需 Python）

双击 `dist\启动 LZ75 驱动.cmd`（或直接把 `LZ75-Driver-Portable.html` 拖进 Chrome / Edge）：

1. 用数据线把 LZ75 直连电脑，关闭其它可能占用配置接口的驱动软件；
2. 浏览器页面右上角点 **「连接键盘」**，在弹窗里选中 **LZ75 / usage 0xFF1B** 并允许；
3. 之后就和在线页面一样使用：触发设置、行程测试、灯光、校准与设置。

说明：
- 所有逻辑（HID 收发、心跳、协议解析、状态机）都在页面内通过 WebHID 完成，HTML 已内联全部 CSS/JS/布局数据，**零外部请求**；
- 授权是一次性的浏览器权限，之后再次打开页面会自动识别已授权的键盘；换浏览器/清除站点数据后需要重新点一次「连接键盘」；
- 导出备份会通过浏览器下载 `lz75-backup.json`，导入同理；
- 修改源文件后重新构建：`python tools/build_portable.py`（同时生成 `.cmd` 启动器，`.cmd` 用 Edge/Chrome 的 `--app` 无地址栏窗口打开页面）。

## 二、Python 版

```bat
pip install -r requirements.txt
python -m lz75
```

自动打开 `http://127.0.0.1:8757/`（可加 `--port 8760`、`--no-browser`）。关闭终端即退出，不常驻后台。

## 功能

| 页面 | 能做什么 |
|---|---|
| **触发设置** | 点击键帽多选（全选/清空）；“触发行程”0.1–3.7 mm（0.1 mm 步进）；RT 快速触发及按下/抬起灵敏度；高级选项支持独立释放行程（RT 关）或独立 RT 结束点（RT 开）；应用到选中或全部 82 键；4 个快捷预设（FPS 急停 / MOBA / 打字 / 出厂默认）。键帽按行程热力着色，右上角显示当前 mm |
| **行程测试** | 开启监听后实时显示每个键的下压深度（0.1 mm 分辨率）与按键排行，离开页面自动停止 |
| **灯光** | 14 种板载灯效、亮度、速度、颜色、方向、全彩开关、自动巡览（每 4 秒切一种效果）；注意极光(0x00)会被固件强制清除全彩位 |
| **校准与设置** | 全键校准（进度条 + 82 键点阵 + 可中止）、单键校准；回报率 1/2/4/8 kHz；去抖 0–6；关灯/休眠时间；导出/导入备份 JSON；恢复默认行程；设备信息与操作日志 |

## 命令行工具

```bat
python tools\learn_layout.py      :: 按键矩阵采集（首次验证用，结果已确认：82/82）
python tools\build_portable.py    :: 重新生成单文件便携版到 dist/
```

## 目录结构

```
lz75/
  constants.py     协议常量（命令字、子命令、矩阵尺寸、单位）
  transport.py     HID 收发：异步读线程、应答匹配、心跳线程（Python 版）
  device.py        设备模型：信息/单键读写/行程监听/校准/灯光/设置
  layout.py        82 键物理布局 + 矩阵坐标（已实机 82/82 验证）
  server.py        本地 HTTP 服务与 JSON API（Python 版）
  web/
    index.html, style.css, app.js   共用前端（对 api() 抽象，两版通用）
    webhid.js     便携版设备层：WebHID 传输 + 与 server.py 等价的进程内 API
  learned_layout.json  实机采集记录
tools/learn_layout.py  按键矩阵采集脚本
tools/build_portable.py 单文件便携版构建脚本
docs/PROTOCOL.md       反向工程协议笔记与实测结论
docs/PORTABLE.md       便携版设计与测试说明
dist/                  构建产物（便携版 HTML + 启动器，不入 git）
releases/              各版本存档（源码 zip 等）
```

## 协议要点（详见 docs/PROTOCOL.md）

- 接口 `MI_02`（usage page `0xFF1B`），Report ID `1`，63 字节双向报文：`[cmd, p0, p1, p2, len, data…]`
- 心跳 `0x01` 每秒一次；单键触发参数用 `0x21` 位图写入 + `0x21 0x05` 读回；行程监听 `0x21 sub2` 后设备用 `0x21 sub1` 上报
- 灯光 `0x07` 12 字节块：`[0]模式 [1]亮度 [2]速度 [3..5]保留 [6..8]RGB [9]方向 [10]全彩 [11]flag`
- 本机固件 `V1_11_06` 不支持 `0x23`（原始 ADC 流）与 `0x24`（SOCD）

## 已知限制

- 改键 / 宏 / 高级键（DKS、MT、TGL）与逐键自定义灯光暂未实现：这些设置写入后固件无法读回，需要 PC 侧维护完整状态，后续版本再做
- 灯效模式的中文名称取自同 ODM 的公开资料（TG700 同族）；其中 `0x10`、`0x08` 连官方都未命名
- 便携版依赖浏览器 WebHID，只能在桌面版 Chromium 系浏览器（Chrome / Edge / Brave 等）中运行；Safari / Firefox 不支持
- 仅在本机（固件 V1_11_06）上验证；同 PID 其它批次/固件如行为不同请以 `docs/PROTOCOL.md` 为准排查

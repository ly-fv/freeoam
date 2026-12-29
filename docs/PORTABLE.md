# 便携版（单文件 HTML + WebHID）设计与测试

## 目标

不依赖 Python、不依赖本地服务、不安装任何东西：一个 HTML 文件就是完整驱动，可放 U 盘、可发微信、离线可用。
Chrome / Edge 自带的 WebHID 直接访问键盘的厂商 HID 集合（`usagePage 0xFF1B`），和 Python 版走的是同一套 63 字节报文。

## 结构

```
dist/LZ75-Driver-Portable.html    构建产物（约 88 KB，全部内联：CSS + 布局 JSON + webhid.js + app.js）
dist/启动 LZ75 驱动.cmd            用 Edge/Chrome 的 --app 模式打开（无地址栏，像原生小应用）
```

`lz75/web/app.js` 是两版共用的：它只调用 `api(path, body)`。Python 版里 `api()` 走 `fetch` 访问本地服务；
便携版里 `window.LZ75_PORTABLE = true`，`api()` 直接转给 `window.LZ75Web.api()`（`webhid.js`，浏览器内实现与 `server.py` 完全相同的接口与返回结构）。

`webhid.js` 是 `transport.py` + `device.py` + `server.py` 的浏览器内等价实现：
- `navigator.hid.getDevices()/requestDevice()` + `device.sendReport(1, 63字节)` + `inputreport` 事件；
- 每 1 秒心跳 `01 01`（固件 1.5 秒无命令会停发行程通知）；
- 请求串行队列 + 按命令字（及子命令）匹配异步应答，支持多包应答（`0x0D` 2 包、`0x10` 6 包、校准进度持续推送）；
- 行程监听 `0x21 sub2` → `0x21 sub1` 上报累加到 `travelEvents/travelState`；全键校准进度同样由监听器维护；
- 备份导出改为浏览器 Blob 下载；断开后不会自动重连，需再点「连接键盘」。

构建：`python tools/build_portable.py` 读取 `index.html / style.css / app.js / webhid.js` 与 `layout.to_dict()`，做字符串替换后输出单文件。

## 测试

1. **协议逻辑自测（Mock HID）**：`tools/` 之外的一次性脚本（见 git 历史里 `.probe/make_portable_test.py` 思路）在页面里用假 `navigator.hid`
   模拟 LZ75 固件（实现 `0x01/0x07/0x0A/0x0D/0x0E/0x14/0x15/0x21` 全部子命令、行程通知、校准进度），
   然后对真实 `webhid.js` 跑 41 条断言：`/api/state` 快照、按键写入读回（含 mode 13）、灯光（含极光清全彩位）、
   行程监听与增量拉取、回报率/去抖/休眠、单键/全键校准、备份/恢复、断开与重连、恢复默认。**结果 41 PASS / 0 FAIL。**
2. **UI 冒烟**：把 Mock 注入最终的便携版 HTML，用无头 Edge 打开并自动点击「连接键盘」、多选键帽、切换灯光页，截图确认界面与本地服务版一致，运行期无 JS 报错。
3. **离线态**：直接打开文件未授权时展示引导条与「连接键盘」按钮。
4. **真机验证**：已在实机上用桌面浏览器打开便携版并通过 WebHID 授权连接，各项功能正常（2026-12-29）。

## 注意

- 必须用桌面版 Chrome / Edge（或其它 Chromium 系）打开；Firefox / Safari 没有 WebHID；
- `file://` 打开即可用（属于安全上下文）；如果企业策略禁用 WebHID 则无解，可退回 Python 版；
- 一次只允许一个页面持有键盘配置接口；打开便携版前先关掉 Python 版服务或其它厂商驱动；
- 浏览器可能按站点（`file://`）记忆授权，换目录/换浏览器后需要重新点一次「连接键盘」。

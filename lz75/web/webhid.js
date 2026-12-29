/* LZ75 便携版：浏览器内 WebHID 设备层（无 Python / 无本地服务）
 * 对 app.js 暴露 window.LZ75Web.api(path, body)，接口与本地 HTTP API 完全一致。
 * 协议见 docs/PROTOCOL.md：VID 0416 / PID 7401，vendor collection usagePage 0xFF1B，
 * Report ID 1，63 字节双向报文。
 */
(function () {
  "use strict";

  const VID = 0x0416, PID = 0x7401, USAGE_PAGE = 0xff1b;
  const APP = window.LZ75_APP || { name: "LZ75 驱动", version: "0.2.0" };
  const LAYOUT = window.LZ75_LAYOUT || { keys_def: [] };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowMs = () => (window.performance ? performance.now() : Date.now());

  function toBytes(payload) {
    const body = new Uint8Array(63);
    const n = Math.min(payload.length, 63);
    for (let i = 0; i < n; i++) body[i] = payload[i] & 0xff;
    return body;
  }

  function bitmapBytes(cells) {
    const bm = new Uint8Array(22);
    for (const [r, c] of cells) {
      if (r < 0 || r > 5 || c < 0 || c > 21) throw new Error("矩阵坐标越界: " + r + "," + c);
      bm[c] |= 1 << r;
    }
    return bm;
  }

  class Device {
    constructor() {
      this.dev = null;
      this.inbox = [];
      this.seq = 0;
      this.hbTimer = null;
      this._lock = Promise.resolve();
      this.logs = [];
      this.info = null;
      this.travelEvents = [];
      this.travelState = {};
      this.travelSeq = 0;
      this.monitoring = false;
      this.calib = { active: false, state: null, cells: [], updated: 0 };
      this.userDisconnected = false;
      this._onReport = this._onReport.bind(this);
    }

    log(msg, level = "info") {
      const d = new Date();
      const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, "0")).join(":");
      this.logs.push({ t, level, msg: String(msg) });
      if (this.logs.length > 200) this.logs.splice(0, this.logs.length - 200);
    }

    get connected() { return !!(this.dev && this.dev.opened); }

    async _granted() {
      if (!navigator.hid) return null;
      let list = [];
      try { list = await navigator.hid.getDevices(); } catch (e) { list = []; }
      return list.find((d) => d.vendorId === VID && d.productId === PID &&
        (d.collections || []).some((c) => c.usagePage === USAGE_PAGE)) || null;
    }

    async connect(allowPrompt) {
      if (this.connected) return;
      if (!window.isSecureContext) {
        throw new Error("当前页面不在安全上下文中，WebHID 不可用：请用 Chrome/Edge 直接打开本 HTML 文件");
      }
      if (!navigator.hid) {
        throw new Error("当前浏览器不支持 WebHID，请用桌面版 Chrome 或 Edge 打开本页面");
      }
      let dev = await this._granted();
      if (!dev) {
        if (!allowPrompt) throw new Error("键盘尚未授权：请点击右上角「连接键盘」并选择 LZ75（usage page 0xFF1B）");
        let arr = [];
        try {
          arr = await navigator.hid.requestDevice({
            filters: [{ vendorId: VID, productId: PID, usagePage: USAGE_PAGE }],
          });
        } catch (e) {
          throw new Error("未授权访问键盘：" + (e && e.message ? e.message : e));
        }
        dev = (arr || []).find((d) => (d.collections || []).some((c) => c.usagePage === USAGE_PAGE)) || (arr || [])[0];
        if (!dev) throw new Error("没有选择键盘（请在弹窗里选中 LZ75 / usage 0xFF1B）");
      }
      if (!dev.opened) {
        try { await dev.open(); } catch (e) {
          throw new Error("无法打开键盘配置接口：" + (e && e.message ? e.message : e) + "（是否被其它驱动软件占用？）");
        }
      }
      this.dev = dev;
      this.userDisconnected = false;
      this.inbox = []; this.seq = 0;
      this.travelEvents = []; this.travelState = {}; this.travelSeq = 0; this.monitoring = false;
      this.calib = { active: false, state: null, cells: [], updated: 0 };
      dev.addEventListener("inputreport", this._onReport);
      if (this.hbTimer) clearInterval(this.hbTimer);
      this.hbTimer = setInterval(() => { this.send([0x01, 0x01]).catch(() => {}); }, 1000);
      await sleep(40);
      try { await this.readInfo(); } catch (e) { /* info 读取失败留给 snapshot 报错 */ }
      this.log("已连接: " + (this.info ? this.info.model : "LZ75"));
    }

    async disconnect() {
      if (this.hbTimer) { clearInterval(this.hbTimer); this.hbTimer = null; }
      const dev = this.dev;
      this.dev = null;
      this.userDisconnected = true;
      this.monitoring = false;
      if (dev) {
        try { dev.removeEventListener("inputreport", this._onReport); } catch (e) {}
        try { if (dev.opened) await dev.close(); } catch (e) {}
      }
      this.log("已断开连接");
    }

    _onReport(e) {
      if (!this.dev || e.device !== this.dev) return;
      const u = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      const frame = new Uint8Array(1 + u.length);
      frame[0] = e.reportId;
      frame.set(u, 1);
      const item = { seq: ++this.seq, pkt: frame };
      this.inbox.push(item);
      if (this.inbox.length > 4096) this.inbox.splice(0, 1024);
      this._dispatch(frame);
    }

    _dispatch(pkt) {
      if (pkt.length < 10 || pkt[1] !== 0x21) return;
      if (pkt[5] === 3 && pkt[6] === 0x01) {
        const row = pkt[7], col = pkt[8], travel = pkt[9];
        this.travelSeq += 1;
        this.travelEvents.push({ seq: this.travelSeq, row, col, travel, t: Date.now() / 1000 });
        if (this.travelEvents.length > 6000) this.travelEvents.splice(0, 2000);
        this.travelState[row + "," + col] = travel;
      } else if (pkt[6] === 8 && pkt[5] >= 24) {
        const bm = pkt.slice(8, 30);
        const cells = [];
        for (let c = 0; c < 22; c++) for (let r = 0; r < 6; r++) if ((bm[c] >> r) & 1) cells.push([r, c]);
        this.calib = { active: pkt[7] === 1, state: pkt[7], cells, updated: Date.now() / 1000 };
      }
    }

    // ---- low level --------------------------------------------------------
    async send(payload) {
      const dev = this.dev;
      if (!dev || !dev.opened) throw new Error("键盘未连接");
      await dev.sendReport(0x01, toBytes(payload));
    }

    _serial(fn) {
      const p = this._lock.then(fn, fn);
      this._lock = p.then(() => {}, () => {});
      return p;
    }

    async _waitFor(pred, since, timeout) {
      const deadline = nowMs() + timeout;
      for (;;) {
        for (const it of this.inbox) if (it.seq > since && pred(it.pkt)) return it.pkt;
        if (nowMs() >= deadline) return null;
        await sleep(3);
      }
    }

    request(payload, pred, timeout = 700) {
      return this._serial(async () => {
        const since = this.seq;
        await this.send(payload);
        return this._waitFor(pred, since, timeout);
      });
    }

    requestPackets(payload, pred, count, timeout = 1000, gap = 220) {
      return this._serial(async () => {
        const since = this.seq;
        await this.send(payload);
        const out = [];
        let cursor = since;
        let last = nowMs();
        const deadline = nowMs() + timeout;
        while (nowMs() < deadline && out.length < count) {
          let got = false;
          for (const it of this.inbox) {
            if (it.seq > cursor && pred(it.pkt)) {
              out.push(it.pkt);
              cursor = it.seq;
              got = true;
              if (out.length >= count) break;
            }
          }
          if (got) { last = nowMs(); continue; }
          if (out.length && nowMs() - last > gap) break;
          await sleep(3);
        }
        return out;
      });
    }

    // ---- protocol helpers ---------------------------------------------------
    static is(pkt, cmd, sub) {
      if (!pkt || pkt.length < 7 || pkt[1] !== cmd) return false;
      if (sub !== undefined && sub !== null && pkt[6] !== sub) return false;
      return true;
    }

    async heartbeat(timeout = 500) {
      const p = await this.request([0x01, 0x01], (x) => Device.is(x, 0x01), timeout);
      if (!p || p.length < 21) return null;
      return { raw: "", win_locked: !!p[6], connection: p[11], calibrated: !!p[20] };
    }

    async readInfo() {
      const pkts = await this.requestPackets([0x0d], (p) => Device.is(p, 0x0d), 2);
      const info = {
        model: "", mcu: "", bootloader: "", kind: "", customer: "", product: "", firmware: "",
        build_date: "", serial: "", max_travel: 36, fn_mask: "", calibrated: null, win_locked: null,
      };
      const dec = (p) => {
        const bytes = p.slice(6, 6 + p[5]);
        let s = "";
        for (let i = 0; i < bytes.length; i++) { if (bytes[i] === 0) break; s += String.fromCharCode(bytes[i]); }
        return s;
      };
      for (const p of pkts) {
        if (p[4] === 0) {
          info.model = dec(p);
          const parts = info.model.split(",");
          if (parts.length >= 6) {
            info.mcu = parts[0]; info.bootloader = parts[1]; info.kind = parts[2]; info.customer = parts[3];
            info.product = parts[4]; info.firmware = parts.slice(5).join(",");
          }
        } else if (p[4] === 1) info.build_date = dec(p);
      }
      let p = await this.request([0x15], (x) => Device.is(x, 0x15));
      if (p && p[5] > 0) info.serial = dec(p).trim();
      p = await this.request([0x21, 0, 0, 0, 0x18, 4], (x) => Device.is(x, 0x21, 4));
      if (p && p.length > 7) info.max_travel = p[7];
      p = await this.request([0x0e], (x) => Device.is(x, 0x0e));
      if (p && p[5] > 0) info.fn_mask = Array.from(p.slice(6, 6 + p[5])).map((b) => b.toString(16).padStart(2, "0")).join("");
      const hb = await this.heartbeat();
      if (hb) { info.calibrated = hb.calibrated; info.win_locked = hb.win_locked; }
      this.info = info;
      return info;
    }

    async getKey(row, col, retries = 2) {
      for (let i = 0; i < retries; i++) {
        const p = await this.request([0x21, 0, 0, 0, 0x18, 5, row, col], (x) => Device.is(x, 0x21, 5));
        if (p && p.length >= 12 && p[7] !== 0xff) {
          return { mode: p[7], actuation: p[8], release: p[9], rt_press: p[10], rt_release: p[11] };
        }
      }
      return { mode: 0xff, actuation: 0xff, release: 0xff, rt_press: 0xff, rt_release: 0xff };
    }

    async setKeys(cells, st) {
      const bm = bitmapBytes(cells);
      const payload = [0x21, 0, 0, 0, 0x18, st.mode & 0xff, ...bm,
        st.actuation & 0xff, st.release & 0xff, st.rt_press & 0xff, st.rt_release & 0xff];
      const p = await this.request(payload, (x) => Device.is(x, 0x21, 0), 900);
      return !!p;
    }

    async resetAllKeys() {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 6], (x) => Device.is(x, 0x21, 0), 1200);
      return !!p;
    }

    async setMonitor(cells, on) {
      if (on) {
        const payload = [0x21, 0, 0, 0, 0x18, 2, ...bitmapBytes(cells)];
        return !!(await this.request(payload, (x) => Device.is(x, 0x21, 0)));
      }
      return !!(await this.request([0x21, 0, 0, 0, 0x18, 3], (x) => Device.is(x, 0x21, 0)));
    }

    async getPolling() {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 9, 0], (x) => Device.is(x, 0x21, 9));
      return p && p.length > 7 ? p[7] : null;
    }
    async setPolling(v) {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 9, 1, v], (x) => Device.is(x, 0x21, 9), 1000);
      return p && p.length > 7 ? p[7] : null;
    }
    async getDebounce() {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 10, 0], (x) => Device.is(x, 0x21, 10));
      return p && p.length > 7 ? p[7] : null;
    }
    async setDebounce(v) {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 10, 1, v], (x) => Device.is(x, 0x21, 10), 1000);
      return p && p.length > 7 ? p[7] : null;
    }

    static lightCmd(zone) { return zone === "key" ? 0x07 : 0x08; }
    async getLighting(zone = "key") {
      const cmd = Device.lightCmd(zone);
      const p = await this.request([cmd, 0x01], (x) => Device.is(x, cmd) && x[5] >= 12);
      if (!p) return new Array(12).fill(0);
      return Array.from(p.slice(6, 18));
    }
    async setLighting(zone, values) {
      const cmd = Device.lightCmd(zone);
      await this._serial(async () => { await this.send([cmd, 0, 0, 0, 0x0e, ...values.slice(0, 12)]); });
      await sleep(70);
      return true;
    }
    async lightModes(zone = "key") {
      const cmd = zone === "key" ? 0x0a : 0x02;
      const p = await this.request([cmd, 0x01], (x) => Device.is(x, cmd));
      if (!p) return [];
      const modes = [];
      for (let i = 0; i < p[5]; i++) {
        const v = p[6 + i];
        if (v === 0xa5 && p[7 + i] === 0x5a) break;
        modes.push(v);
      }
      return modes;
    }

    async getSleep() {
      const p = await this.request([0x14, 0x02], (x) => Device.is(x, 0x14));
      if (!p || p.length < 13) return null;
      return [p[10], (p[11] << 8) | p[12]];
    }
    async setSleep(lightOff, sleepS) {
      const payload = [0x14, 0x01, 0, 0, 0, 0, 0, 0, 0, lightOff & 0xff, (sleepS >> 8) & 0xff, sleepS & 0xff, 0];
      const p = await this.request(payload, (x) => Device.is(x, 0x14), 900);
      return !!p;
    }

    async calibrateKey(row, col) {
      const p = await this.request([0x21, 0, 0, 0, 0x18, 7, row, col], (x) => Device.is(x, 0x21, 7), 900);
      return !!p;
    }
  }

  const D = new Device();

  // ---- app-level API (mirrors lz75/server.py) ---------------------------------
  async function ensure() {
    if (!D.connected) await D.connect(false);
    return D;
  }

  function allCells() {
    return LAYOUT.keys_def.map((k) => [k.row, k.col]);
  }

  function infoDict() {
    return Object.assign({}, D.info);
  }

  async function snapshot() {
    if (!D.connected) {
      if (D.userDisconnected) {
        return { connected: false, error: "已断开连接：点击右上角「连接键盘」重新连接", app: APP };
      }
      try { await D.connect(false); } catch (e) {
        return { connected: false, error: e.message || String(e), app: APP };
      }
    }
    const t0 = nowMs();
    const keys = {};
    for (const k of LAYOUT.keys_def) {
      const ks = await D.getKey(k.row, k.col, 1);
      if (ks.mode !== 0xff) keys[k.row + "," + k.col] = ks;
    }
    const [light, modes, polling, debounce, sl, hb] = await Promise.all([
      D.getLighting("key"), D.lightModes("key"), D.getPolling(), D.getDebounce(), D.getSleep(), D.heartbeat(450),
    ]);
    return {
      connected: true,
      app: APP,
      info: infoDict(),
      keys,
      lighting: { key: light },
      light_modes: { key: modes },
      polling, debounce,
      sleep: sl || [0, 0],
      heartbeat: hb,
      monitoring: D.monitoring,
      calib: D.calib,
      layout: LAYOUT,
      logs: D.logs.slice(-60),
      read_ms: Math.round(nowMs() - t0),
    };
  }

  async function backup() {
    const snap = await snapshot();
    if (!snap.connected) throw new Error("键盘未连接");
    return {
      format: "lz75-backup-v1",
      created_at: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; })(),
      device: snap.info.model,
      firmware: snap.info.firmware,
      keys: snap.keys,
      lighting: snap.lighting,
      light_modes: snap.light_modes,
      polling: snap.polling,
      debounce: snap.debounce,
      sleep: snap.sleep,
    };
  }

  async function restore(data) {
    if (!data || data.format !== "lz75-backup-v1") throw new Error("不是有效的 LZ75 备份文件");
    await ensure();
    const groups = new Map();
    for (const cell of Object.keys(data.keys || {})) {
      const [r, c] = cell.split(",").map(Number);
      const ks = data.keys[cell];
      const sig = [ks.mode, ks.actuation, ks.release, ks.rt_press, ks.rt_release].join(",");
      if (!groups.has(sig)) groups.set(sig, { st: ks, cells: [] });
      groups.get(sig).cells.push([r, c]);
    }
    let n = 0;
    for (const { st, cells } of groups.values()) {
      const ok = await D.setKeys(cells, { mode: +st.mode, actuation: +st.actuation, release: +st.release, rt_press: +st.rt_press, rt_release: +st.rt_release });
      if (!ok) throw new Error("写入按键设置超时");
      n += cells.length;
    }
    const lk = data.lighting && data.lighting.key;
    if (lk && lk.length) await D.setLighting("key", lk.slice(0, 12).map((v) => +v));
    if ([1, 2, 4, 8].includes(+data.polling)) await D.setPolling(+data.polling);
    if (typeof data.debounce === "number") await D.setDebounce(Math.max(0, Math.min(6, data.debounce)));
    if (Array.isArray(data.sleep) && data.sleep.length === 2) await D.setSleep(+data.sleep[0], +data.sleep[1]);
    D.log("已从备份恢复 " + n + " 个按键设置");
    return { ok: true, keys: n };
  }

  async function api(path, body) {
    try {
      if (path === "/api/state") return await snapshot();
      if (path === "/api/connect") { await D.connect(true); return { ok: true }; }
      if (path === "/api/disconnect") { await D.disconnect(); return { ok: true }; }
      if (path === "/api/logs") return { logs: D.logs.slice(-80) };
      if (path === "/api/calibrate/progress") return D.calib;
      if (path === "/api/backup") return await backup();
      if (path === "/api/restore") return await restore(body);
      if (path.startsWith("/api/travel")) {
        const m = /since=(\d+)/.exec(path);
        const since = m ? +m[1] : 0;
        return {
          seq: D.travelSeq,
          events: D.travelEvents.filter((e) => e.seq > since),
          state: Object.assign({}, D.travelState),
          monitoring: D.monitoring,
          calib: D.calib,
        };
      }

      await ensure();
      if (path === "/api/keys") {
        const cells = body.cells.map((c) => [c[0], c[1]]);
        const st = { mode: body.mode, actuation: body.actuation, release: body.release, rt_press: body.rt_press || 0, rt_release: body.rt_release || 0 };
        const ok = await D.setKeys(cells, st);
        if (!ok) throw new Error("写入超时：键盘没有应答");
        const back = {};
        for (const [r, c] of cells) back[r + "," + c] = await D.getKey(r, c, 2);
        let msg = `写入 ${cells.length} 个键: 模式${st.mode} 触发${(st.actuation / 10).toFixed(1)}mm`;
        if (st.mode === 12 || st.mode === 13) msg += ` RT ${(st.rt_press / 10).toFixed(1)}/${(st.rt_release / 10).toFixed(1)}mm`;
        D.log(msg);
        return { ok: true, keys: back };
      }
      if (path === "/api/keys/reset") {
        const ok = await D.resetAllKeys();
        if (!ok) throw new Error("重置超时：键盘没有应答");
        D.log("已重置全部按键为出厂触发参数（校准基线会重新学习）", "warn");
        return { ok: true };
      }
      if (path === "/api/settings/polling") {
        const v = await D.setPolling(+body.value);
        D.log("回报率 -> " + v + " kHz");
        return { ok: v !== null, value: v };
      }
      if (path === "/api/settings/debounce") {
        const v = await D.setDebounce(+body.value);
        D.log("去抖 -> " + v);
        return { ok: v !== null, value: v };
      }
      if (path === "/api/settings/sleep") {
        const ok = await D.setSleep(+body.light_off, +body.sleep);
        D.log(`休眠设置 -> 关灯 ${body.light_off}s / 休眠 ${body.sleep}s`);
        return { ok, sleep: (await D.getSleep()) || [0, 0] };
      }
      if (path === "/api/lighting") {
        const zone = body.zone || "key";
        const vals = body.values.slice(0, 12).map((v) => +v & 0xff);
        await D.setLighting(zone, vals);
        D.log(`灯光(${zone}) -> [${vals.join(", ")}]`);
        return { ok: true, values: await D.getLighting(zone) };
      }
      if (path === "/api/monitor") {
        if (body.on) {
          const ok = await D.setMonitor(allCells(), true);
          D.monitoring = ok;
          if (ok) D.travelState = {};
          return { ok, monitoring: D.monitoring };
        }
        await D.setMonitor(null, false);
        D.monitoring = false;
        D.travelState = {};
        return { ok: true, monitoring: false };
      }
      if (path === "/api/calibrate/key") {
        const ok = await D.calibrateKey(+body.row, +body.col);
        D.log(`单键校准 (${body.row},${body.col}) -> ${ok ? "已开始" : "无应答"}`);
        return { ok };
      }
      if (path === "/api/calibrate/all") {
        if ((body.action || "start") === "start") {
          D.calib = { active: true, state: 1, cells: [], updated: Date.now() / 1000 };
          await D._serial(() => D.send([0x21, 0, 0, 0, 0x18, 8, 0x00]));
          D.log("开始全键校准：请把每个键按到底再松开", "warn");
        } else {
          await D._serial(() => D.send([0x21, 0, 0, 0, 0x18, 8, 0x01]));
          D.log("已请求中止全键校准", "warn");
        }
        return { ok: true, calib: D.calib };
      }
      throw new Error("未知接口: " + path);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (path !== "/api/state" && path !== "/api/travel" && !path.startsWith("/api/travel") && path !== "/api/logs") {
        D.log("操作失败: " + msg, "error");
      }
      throw e;
    }
  }

  window.LZ75Web = { api, device: D };
})();

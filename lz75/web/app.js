/* LZ75 驱动前端逻辑（无依赖） */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

async function api(path, body) {
  if (window.LZ75_PORTABLE && window.LZ75Web) {
    return window.LZ75Web.api(path, body);
  }
  const opt = { method: body === undefined ? "GET" : "POST", headers: {} };
  if (body !== undefined) {
    opt.headers["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(path, opt);
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok || (data && data.error)) {
    throw new Error((data && data.error) || ("HTTP " + res.status));
  }
  return data;
}

function toast(msg, kind = "ok") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast show " + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = "toast"; }, 2600);
}

const mm = (raw) => (raw / 10).toFixed(1);

const S = {
  snap: null,
  connected: false,
  layout: null,
  keys: {},
  maxTravel: 37,
  sel: new Set(),
  dirty: false,
  actEls: {},
  travelEls: {},
  built: false,
  tab: "act",
  light: [],
  lightDraft: [],
  lightModes: [],
  travel: { seq: 0, state: {}, monitoring: false, timer: null, calib: null },
  calibTimer: null,
  calib: { active: false, state: null, cells: [] },
  logs: [],
};

const FX_NAMES = {
  0x00: ["极光", "单色渐变；全彩开关对本模式无效"],
  0x01: ["呼吸", "亮度渐亮渐暗"],
  0x02: ["静态常亮", "单色恒亮，主色生效"],
  0x03: ["闪烁", "整体明灭"],
  0x04: ["条纹", "条纹流动划过"],
  0x06: ["烟火", "随机绽放的点"],
  0x07: ["极速响应", "按下即亮并拖尾"],
  0x08: ["模式 0x08", "厂商未命名"],
  0x09: ["自动涟漪", "自动扩散的波纹"],
  0x0B: ["音乐律动", "跟随环境声音变化"],
  0x0C: ["自定义", "逐键配色（驱动暂未提供画板）"],
  0x0E: ["涟漪", "扩散波纹"],
  0x0F: ["响应", "按下点亮，松开熄灭"],
  0x10: ["模式 0x10", "厂商未命名"],
};

/* ============================ 键盘渲染 ============================ */
function buildBoards() {
  const L = S.layout;
  for (const [boardId, els, interactive] of [["#boardAct", S.actEls, true], ["#boardTravel", S.travelEls, false]]) {
    const board = $(boardId);
    board.innerHTML = "";
    for (const k of L.keys_def) {
      const cell = k.row + "," + k.col;
      const wrap = document.createElement("div");
      wrap.className = "key";
      wrap.style.left = (k.x / L.width * 100) + "%";
      wrap.style.top = (k.y / L.height * 100) + "%";
      wrap.style.width = (k.w / L.width * 100) + "%";
      wrap.style.height = (k.h / L.height * 100) + "%";
      const cap = document.createElement("button");
      cap.type = "button";
      cap.className = "cap";
      cap.dataset.cell = cell;
      const text = k.label || "Space";
      const lbl = document.createElement("span");
      lbl.className = "lbl" + (text.length > 2 ? " small" : "");
      lbl.textContent = text;
      cap.appendChild(lbl);
      if (interactive) {
        const badge = document.createElement("span");
        badge.className = "badge";
        const rt = document.createElement("span");
        rt.className = "rtmark";
        rt.textContent = "RT";
        cap.appendChild(badge);
        cap.appendChild(rt);
        cap.addEventListener("click", () => toggleSelect(cell));
        els[cell] = { cap, lbl, badge, rt };
      } else {
        const fill = document.createElement("i");
        fill.className = "fill";
        const tval = document.createElement("span");
        tval.className = "tval";
        cap.appendChild(fill);
        cap.appendChild(tval);
        els[cell] = { cap, lbl, fill, tval };
      }
      wrap.appendChild(cap);
      board.appendChild(wrap);
    }
  }
}

function heatColor(ap) {
  const t = Math.max(0, Math.min(1, (ap - 1) / Math.max(1, S.maxTravel - 1)));
  const hue = 8 + t * 200;
  return { hue, bg: `hsl(${hue} 46% 24%)`, bd: `hsl(${hue} 60% 48%)` };
}

function colorize(cap, ap) {
  const c = heatColor(ap);
  cap.style.background = `linear-gradient(180deg, ${c.bg}, hsl(${c.hue} 50% 17%))`;
  cap.style.borderColor = c.bd;
}

function renderActBoard() {
  for (const cell in S.actEls) {
    const el = S.actEls[cell];
    const ks = S.keys[cell];
    if (!ks || ks.mode === 0xff) { el.cap.style.display = "none"; continue; }
    colorize(el.cap, ks.actuation);
    el.badge.textContent = mm(ks.actuation);
    const isRt = ks.mode === 12 || ks.mode === 13;
    el.rt.style.display = isRt ? "" : "none";
    el.cap.classList.toggle("selected", S.sel.has(cell));
  }
}

/* ============================ 选择与面板 ============================ */
function orderedSelection() {
  if (!S.layout) return [];
  return S.layout.keys_def.map(k => k.row + "," + k.col).filter(c => S.sel.has(c));
}

function toggleSelect(cell) {
  if (S.sel.has(cell)) S.sel.delete(cell); else S.sel.add(cell);
  renderSelChips();
  renderActBoard();
  syncPanelFromSelection();
}

function renderSelChips() {
  const box = $("#selChips");
  const sel = orderedSelection();
  if (!sel.length) { box.innerHTML = '<span class="muted">未选中任何按键（右侧参数可直接“应用到全部”）</span>'; return; }
  const names = sel.slice(0, 8).map(c => {
    const ks = S.keys[c];
    const k = (S.layout.keys_def.find(d => (d.row + "," + d.col) === c));
    return `<span class="chip">${k ? k.label || "Space" : c}</span>`;
  });
  if (sel.length > 8) names.push(`<span class="chip more">+${sel.length - 8}</span>`);
  box.innerHTML = names.join("");
}

function panelState() {
  const rt = $("#rtChk").checked;
  const adv = $("#advChk").checked;
  const ap = +$("#apRange").value;
  const rel = +$("#relRange").value;
  const rtp = +$("#rtpRange").value;
  const rtr = +$("#rtrRange").value;
  return {
    mode: rt ? (adv ? 13 : 12) : (adv ? 1 : 0),
    actuation: ap,
    release: adv ? rel : ap,
    rt_press: rt ? rtp : 0,
    rt_release: rt ? rtr : 0,
  };
}

function updatePanelUI() {
  const rt = $("#rtChk").checked;
  const adv = $("#advChk").checked;
  $("#apOut").textContent = mm(+$("#apRange").value) + " mm";
  $("#rtpOut").textContent = mm(+$("#rtpRange").value) + " mm";
  $("#rtrOut").textContent = mm(+$("#rtrRange").value) + " mm";
  $("#relOut").textContent = mm(+$("#relRange").value) + " mm";
  $("#relLabel").textContent = rt ? "RT 结束点行程" : "独立释放行程";
  $("#advHint").textContent = rt ? "RT 开启时：回弹到该行程以下才结束 RT" : "RT 关闭时：抬起使用单独的释放行程";
  $("#rtBox").classList.toggle("hidden", !rt);
  $("#relBox").classList.toggle("hidden", !adv);
}

function fillPanel(ks) {
  if (ks) {
    $("#apRange").value = ks.actuation;
    const rt = ks.mode === 12 || ks.mode === 13;
    const adv = ks.mode === 1 || ks.mode === 13;
    $("#rtChk").checked = rt;
    $("#advChk").checked = adv;
    $("#rtpRange").value = ks.rt_press || 5;
    $("#rtrRange").value = ks.rt_release || 5;
    $("#relRange").value = ks.release;
  }
  updatePanelUI();
  S.dirty = false;
  refreshApplyButtons();
}

function refreshApplyButtons() {
  $("#btnApplySel").disabled = S.sel.size === 0 || !S.dirty;
  $("#btnApplySel").textContent = S.sel.size ? `应用到选中 (${S.sel.size})` : "应用到选中";
}

function syncPanelFromSelection() {
  const sel = orderedSelection();
  fillPanel(sel.length ? S.keys[sel[0]] : null);
}

function onPanelInput() {
  updatePanelUI();
  S.dirty = true;
  refreshApplyButtons();
}

function allCells() {
  return S.layout.keys_def.map(k => [k.row, k.col]);
}

async function doApply(cells) {
  const st = panelState();
  if (st.mode === 1 || st.mode === 13) {
    /* 合法：独立释放点 */
  }
  try {
    const r = await api("/api/keys", { cells, ...st });
    for (const c in r.keys) S.keys[c] = r.keys[c];
    renderActBoard();
    fillPanel(orderedSelection().length ? S.keys[orderedSelection()[0]] : null);
    let tip = `已写入 ${cells.length} 个键 · 触发 ${mm(st.actuation)} mm`;
    if (st.rt_press) tip += ` · RT ${mm(st.rt_press)}/${mm(st.rt_release)} mm`;
    toast(tip);
    refreshLogs();
  } catch (e) { toast("写入失败：" + e.message, "err"); }
}

/* ============================ 预设 ============================ */
const PRESETS = [
  { name: "FPS 急停", tag: "CS2 / 无畏契约", desc: "0.5 mm · RT 0.1 / 0.1 mm", s: { mode: 12, actuation: 5, release: 5, rt_press: 1, rt_release: 1 } },
  { name: "MOBA / 动作", tag: "英雄联盟 / 三角洲", desc: "1.2 mm · RT 0.2 / 0.2 mm", s: { mode: 12, actuation: 12, release: 12, rt_press: 2, rt_release: 2 } },
  { name: "日常打字", tag: "办公 / 码字", desc: "2.0 mm · 关闭 RT", s: { mode: 0, actuation: 20, release: 20, rt_press: 0, rt_release: 0 } },
  { name: "出厂默认", tag: "恢复单键默认参数", desc: "1.8 mm · 关闭 RT", s: { mode: 0, actuation: 18, release: 18, rt_press: 0, rt_release: 0 } },
];

function renderPresets() {
  const box = $("#presets");
  box.innerHTML = "";
  for (const p of PRESETS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "preset";
    b.innerHTML = `<em>${p.tag}</em><b>${p.name}</b><span>${p.desc}</span>`;
    b.addEventListener("click", async () => {
      const sel = orderedSelection().map(c => c.split(",").map(Number));
      const target = sel.length ? sel : allCells();
      try {
        const r = await api("/api/keys", { cells: target, ...p.s });
        for (const c in r.keys) S.keys[c] = r.keys[c];
        S.dirty = false;
        renderActBoard();
        syncPanelFromSelection();
        toast(`「${p.name}」已应用到 ${target.length} 个键`);
        refreshLogs();
      } catch (e) { toast("写入失败：" + e.message, "err"); }
    });
    box.appendChild(b);
  }
}

/* ============================ 行程测试 ============================ */
async function setMonitor(on) {
  try {
    const r = await api("/api/monitor", { on });
    S.travel.monitoring = !!r.monitoring;
    $("#btnMon").textContent = S.travel.monitoring ? "停止监听" : "开始监听";
    $("#btnMon").classList.toggle("primary", !S.travel.monitoring);
    if (S.travel.monitoring) {
      S.travel.state = {};
      S.travel.seq = 0;
      resetTravelBoard();
      if (!S.travel.timer) S.travel.timer = setInterval(pollTravel, 45);
    } else {
      clearInterval(S.travel.timer);
      S.travel.timer = null;
      resetTravelBoard();
      renderTravelList();
    }
  } catch (e) { toast("监听失败：" + e.message, "err"); }
}

function resetTravelBoard() {
  for (const cell in S.travelEls) {
    const el = S.travelEls[cell];
    el.cap.classList.remove("has-travel");
    el.fill.style.height = "0%";
    el.tval.textContent = "";
  }
}

function renderTravelCell(cell, travel) {
  const el = S.travelEls[cell];
  if (!el) return;
  const pct = Math.max(0, Math.min(100, travel / S.maxTravel * 100));
  el.fill.style.height = pct + "%";
  const hue = 200 - pct * 2;
  el.fill.style.background = `linear-gradient(180deg, hsla(${hue} 90% 62% / .88), hsla(${hue} 85% 50% / .62))`;
  el.tval.textContent = travel > 0 ? (travel / 10).toFixed(1) : "";
  el.cap.classList.toggle("has-travel", travel > 0);
}

function renderTravelList() {
  const box = $("#travelList");
  const rows = [];
  for (const cell in S.travel.state) {
    const v = S.travel.state[cell];
    if (v > 0) rows.push([cell, v]);
  }
  rows.sort((a, b) => b[1] - a[1]);
  if (!rows.length) { box.innerHTML = '<span class="muted">暂无</span>'; return; }
  box.innerHTML = rows.slice(0, 10).map(([cell, v]) => {
    const k = S.layout.keys_def.find(d => (d.row + "," + d.col) === cell);
    const name = k ? (k.label || "Space") : cell;
    const pct = Math.min(100, v / S.maxTravel * 100);
    return `<div class="travel-item"><span class="k">${name}</span><span class="track"><i style="width:${pct}%"></i></span><span class="v">${(v / 10).toFixed(1)} mm</span></div>`;
  }).join("");
}

async function pollTravel() {
  if (!S.travel.monitoring) return;
  try {
    const r = await api("/api/travel?since=" + S.travel.seq);
    S.travel.seq = r.seq;
    const touched = new Set();
    for (const ev of r.events) {
      const cell = ev.row + "," + ev.col;
      S.travel.state[cell] = ev.travel;
      touched.add(cell);
    }
    for (const cell in r.state) S.travel.state[cell] = r.state[cell];
    if (r.events.length) {
      for (const cell of touched) renderTravelCell(cell, S.travel.state[cell] || 0);
      renderTravelList();
    }
    if (r.calib && (r.calib.state !== S.calib.state || (r.calib.cells || []).length !== (S.calib.cells || []).length || r.calib.active !== S.calib.active)) {
      S.calib = r.calib;
      renderCalib();
    }
  } catch (e) { /* 忽略瞬时错误 */ }
}

/* ============================ 灯光 ============================ */
function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("");
}
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}

function renderFxGrid() {
  const box = $("#fxGrid");
  box.innerHTML = "";
  for (const id of S.lightModes) {
    const [nm, ds] = FX_NAMES[id] || ["模式 0x" + id.toString(16), "未知效果"];
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fx" + (S.lightDraft[0] === id ? " active" : "");
    b.dataset.mode = id;
    b.innerHTML = `<span class="id">MODE 0x${id.toString(16).padStart(2, "0").toUpperCase()}</span><span class="nm">${nm}</span><span class="ds">${ds}</span>`;
    b.addEventListener("click", () => {
      S.lightDraft[0] = id;
      renderFxGrid();
    });
    box.appendChild(b);
  }
}

/* 本平台（M484 + witmodSdk）12 字节灯光块：
 * [0]模式 [1]亮度 [2]速度 [3..5]保留(旧版固件配色位，写入时与[6..8]同步) [6..8]RGB
 * [9]方向/选项 [10]全彩(bit0) [11]flag
 */
function renderLightControls() {
  const d = S.lightDraft;
  $("#ltBright").value = d[1];
  $("#ltBrightOut").textContent = d[1];
  $("#ltSpeed").value = d[2];
  $("#ltSpeedOut").textContent = d[2];
  const hex = rgbToHex(d[6], d[7], d[8]);
  $("#ltColorA").value = hex;
  $("#ltColorAHex").textContent = hex.toUpperCase();
  $("#ltDir").value = d[9] & 7;
  $("#ltDirOut").textContent = d[9] & 7;
  $("#ltFull").checked = !!(d[10] & 1);
  $("#lightRaw").textContent = d.map(v => v.toString(16).padStart(2, "0").toUpperCase()).join(" ");
}

function onLightInput() {
  const d = S.lightDraft;
  d[1] = +$("#ltBright").value;
  d[2] = +$("#ltSpeed").value;
  const a = hexToRgb($("#ltColorA").value);
  d[3] = a[0]; d[4] = a[1]; d[5] = a[2];
  d[6] = a[0]; d[7] = a[1]; d[8] = a[2];
  d[9] = +$("#ltDir").value;
  d[10] = ($("#ltFull").checked ? 1 : 0);
  d[11] = 0;
  renderLightControls();
}

async function applyLight() {
  try {
    const r = await api("/api/lighting", { zone: "key", values: S.lightDraft });
    S.light = r.values.slice();
    S.lightDraft = r.values.slice();
    renderFxGrid();
    renderLightControls();
    toast("灯光已应用");
    refreshLogs();
  } catch (e) { toast("应用失败：" + e.message, "err"); }
}

/* ---- 自动巡览：每 4 秒切换一种效果，方便肉眼找出想要的效果 ---- */
let tourTimer = null;
let tourIdx = 0;
let tourSavedMode = null;

function stopTour(restore) {
  if (tourTimer) { clearInterval(tourTimer); tourTimer = null; }
  $("#btnLightTour").textContent = "自动巡览";
  if (restore && tourSavedMode !== null) {
    S.lightDraft[0] = tourSavedMode;
    tourSavedMode = null;
    api("/api/lighting", { zone: "key", values: S.lightDraft }).then(r => {
      S.light = r.values.slice(); S.lightDraft = r.values.slice();
      renderFxGrid(); renderLightControls();
    }).catch(() => {});
  }
}

async function tourStep() {
  if (tourIdx >= S.lightModes.length) { stopTour(true); toast("巡览结束"); return; }
  const m = S.lightModes[tourIdx++];
  S.lightDraft[0] = m;
  S.lightDraft[10] = ($("#ltFull").checked ? 1 : 0);
  renderFxGrid();
  $("#btnLightTour").textContent = `巡览中 ${tourIdx}/${S.lightModes.length} · 停止`;
  try {
    const r = await api("/api/lighting", { zone: "key", values: S.lightDraft });
    S.light = r.values.slice();
    renderLightControls();
  } catch (e) { /* ignore */ }
}

function startTour() {
  tourSavedMode = S.lightDraft[0];
  tourIdx = 0;
  $("#btnLightTour").textContent = "巡览中 · 停止";
  tourStep();
  tourTimer = setInterval(tourStep, 4000);
}

/* ============================ 校准 ============================ */
function buildCalibGrid() {
  const box = $("#calibGrid");
  if (!S.layout) return;
  const valid = new Set(S.layout.keys_def.map(k => k.row + "," + k.col));
  box.innerHTML = "";
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 22; c++) {
      const i = document.createElement("i");
      const cell = r + "," + c;
      i.dataset.cell = cell;
      i.className = valid.has(cell) ? "wait" : "none";
      i.title = "矩阵 (" + r + "," + c + ")";
      box.appendChild(i);
    }
  }
}

function renderCalib() {
  const cal = S.calib || {};
  const done = new Set((cal.cells || []).map(c => c[0] + "," + c[1]));
  const total = 82;
  const n = Math.min(total, done.size);
  $$("#calibGrid i").forEach(i => {
    if (i.classList.contains("none")) return;
    i.classList.toggle("ok", done.has(i.dataset.cell));
    i.classList.toggle("wait", !done.has(i.dataset.cell));
  });
  const active = !!cal.active;
  $("#btnCalAbort").disabled = !active;
  $("#btnCalAll").disabled = active;
  const prog = $("#calibProgress");
  prog.classList.toggle("hidden", !(active || cal.state !== null));
  $("#calibBar").style.width = (n / total * 100) + "%";
  if (active) {
    $("#calibText").textContent = `正在校准：已稳定 ${n} / ${total} 个键。请把未点亮的键逐个按到底再松开；全部点亮后自动完成。`;
  } else if (cal.state === 0) {
    $("#calibText").textContent = `校准完成：${n} / ${total} 个键已学习静止基线。`;
  } else if (cal.state === 4) {
    $("#calibText").textContent = "校准已中止。可以再次开始全键校准。";
  } else {
    $("#calibText").textContent = "尚未开始。全键校准开始后，请按提示把每个键依次按到底再松开。";
  }
}

async function startCalibAll() {
  try {
    await api("/api/calibrate/all", { action: "start" });
    S.calib = { active: true, state: 1, cells: [] };
    renderCalib();
    if (!S.calibTimer) S.calibTimer = setInterval(pollCalib, 350);
    toast("全键校准已开始：请把每个键按到底再松开");
  } catch (e) { toast("启动失败：" + e.message, "err"); }
}

async function abortCalibAll() {
  try {
    await api("/api/calibrate/all", { action: "abort" });
    toast("已请求中止校准");
  } catch (e) { toast("中止失败：" + e.message, "err"); }
}

async function pollCalib() {
  try {
    const r = await api("/api/calibrate/progress");
    const prevState = S.calib && S.calib.state;
    S.calib = r;
    renderCalib();
    if (!r.active) {
      clearInterval(S.calibTimer); S.calibTimer = null;
      if (r.state === 0) toast("校准完成：全部按键已学习静止基线");
      else if (r.state === 4 && prevState === 1) toast("校准已中止");
    }
  } catch (e) { /* ignore */ }
}

async function calibSingleKey() {
  const v = $("#calKeySel").value;
  if (!v) return;
  const [row, col] = v.split(",").map(Number);
  try {
    await api("/api/calibrate/key", { row, col });
    toast("已发送单键校准：请保持该键静止片刻");
    refreshLogs();
  } catch (e) { toast("校准失败：" + e.message, "err"); }
}

/* ============================ 设置 ============================ */
function renderSettings() {
  const snap = S.snap;
  $("#setPolling").value = String(snap.polling || 8);
  $("#setDebounce").value = snap.debounce ?? 3;
  $("#setDebounceOut").textContent = snap.debounce ?? 3;
  if (snap.sleep) {
    $("#setLightOff").value = snap.sleep[0];
    $("#setSleep").value = snap.sleep[1];
  }
  renderInfoTable();
  $("#logBox").textContent = (S.logs.length ? S.logs : snap.logs || []).map(l => `[${l.t}] ${l.msg}`).join("\n") || "（暂无日志）";
}

function renderInfoTable() {
  const s = S.snap, i = s.info, hb = s.heartbeat || {};
  const rows = [
    ["型号串", i.model],
    ["平台 / MCU", `${i.mcu} · Bootloader ${i.bootloader}`],
    ["产品代号", `${i.product}（客户码 ${i.customer}）`],
    ["固件版本", i.firmware],
    ["编译日期", i.build_date],
    ["序列号", i.serial || "（未写入）"],
    ["最大行程", `${mm(i.max_travel)} mm（0.1 mm 步进）`],
    ["校准状态", i.calibrated ? "已完成校准" : "未校准 / 已重置"],
    ["Win 键锁定", hb.win_locked ? "已锁定" : "未锁定"],
    ["回报率", `${s.polling || "-"} kHz`],
    ["去抖", `${s.debounce}`],
    ["休眠", `关灯 ${s.sleep[0]} s / 休眠 ${s.sleep[1]} s`],
    ["配置通道", "HID MI_02 · usage page 0xFF1B · report 0x01"],
    ["驱动版本", `${s.app.name} v${s.app.version}`],
  ];
  $("#infoTable").innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v ?? "-"}</td></tr>`).join("");
}

async function refreshLogs() {
  try {
    const r = await api("/api/logs");
    S.logs = r.logs || [];
    $("#logBox").textContent = S.logs.map(l => `[${l.t}] ${l.msg}`).join("\n") || "（暂无日志）";
    $("#logBox").scrollTop = $("#logBox").scrollHeight;
  } catch (e) { /* ignore */ }
}

/* ============================ 状态载入 ============================ */
function applyState(snap) {
  if (!snap) return;
  S.snap = snap;
  S.connected = !!snap.connected;
  document.body.classList.toggle("offline", !S.connected);

  const pill = $("#connPill");
  pill.classList.toggle("ok", S.connected);
  pill.classList.toggle("bad", !S.connected);
  $("#connText").textContent = S.connected ? "已连接" : (window.LZ75_PORTABLE ? "连接键盘" : "未连接");

  if (!S.connected) {
    $("#devline").textContent = snap.error ? ("连接失败：" + snap.error) : "键盘未连接";
    return;
  }
  const i = snap.info;
  $("#devline").textContent = `LZ75 82键磁轴 · 固件 ${i.firmware} · 编译 ${i.build_date} · 平台 ${i.mcu} · 读取耗时 ${snap.read_ms} ms`;

  S.keys = snap.keys || {};
  S.maxTravel = i.max_travel || 37;
  S.layout = snap.layout;
  S.light = (snap.lighting && snap.lighting.key ? snap.lighting.key : []).slice();
  S.lightDraft = S.light.slice();
  S.lightModes = (snap.light_modes && snap.light_modes.key ? snap.light_modes.key : []).slice();
  S.calib = snap.calib || { active: false, state: null, cells: [] };
  S.logs = snap.logs || [];

  if (!S.built) {
    buildBoards();
    renderPresets();
    S.built = true;
    buildCalibGrid();
    const sel = $("#calKeySel");
    sel.innerHTML = S.layout.keys_def.map(k => `<option value="${k.row},${k.col}">${k.label || "Space"}</option>`).join("");
  }
  $("#apRange").max = S.maxTravel;
  $("#relRange").max = S.maxTravel;
  $("#apMax").textContent = mm(S.maxTravel) + " mm";
  $("#travelMax").textContent = mm(S.maxTravel);

  /* 只保留仍然存在的选择 */
  const valid = new Set(S.layout.keys_def.map(k => k.row + "," + k.col));
  for (const c of Array.from(S.sel)) if (!valid.has(c)) S.sel.delete(c);

  renderActBoard();
  renderSelChips();
  syncPanelFromSelection();
  renderFxGrid();
  renderLightControls();
  renderSettings();
  renderCalib();
  if (S.calib.active && !S.calibTimer) S.calibTimer = setInterval(pollCalib, 350);
}

async function loadState() {
  try {
    const snap = await api("/api/state");
    applyState(snap);
  } catch (e) {
    $("#devline").textContent = "无法连接本地服务：" + e.message;
    toast("本地服务无响应", "err");
  }
}

/* ============================ 事件绑定 ============================ */
function bindEvents() {
  $$("#tabs button").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));

  $("#btnSelectAll").addEventListener("click", () => {
    S.sel = new Set(S.layout.keys_def.map(k => k.row + "," + k.col));
    renderSelChips(); renderActBoard(); syncPanelFromSelection();
  });
  $("#btnSelectNone").addEventListener("click", () => {
    S.sel.clear();
    renderSelChips(); renderActBoard(); syncPanelFromSelection();
  });

  ["apRange", "relRange", "rtpRange", "rtrRange"].forEach(id => $("#" + id).addEventListener("input", onPanelInput));
  $("#rtChk").addEventListener("change", onPanelInput);
  $("#advChk").addEventListener("change", onPanelInput);

  $("#btnApplySel").addEventListener("click", () => {
    const cells = orderedSelection().map(c => c.split(",").map(Number));
    if (cells.length) doApply(cells);
  });
  $("#btnApplyAll").addEventListener("click", () => {
    if ($("#btnApplyAll").dataset.confirm === "1") {
      $("#btnApplyAll").dataset.confirm = "0";
      doApply(allCells());
    } else {
      $("#btnApplyAll").dataset.confirm = "1";
      $("#btnApplyAll").textContent = "确认应用到全部 82 键";
      setTimeout(() => { $("#btnApplyAll").dataset.confirm = "0"; $("#btnApplyAll").textContent = "应用到全部"; }, 3000);
    }
  });

  $("#btnMon").addEventListener("click", () => setMonitor(!S.travel.monitoring));

  ["ltBright", "ltSpeed", "ltColorA", "ltDir", "ltFull"].forEach(id =>
    $("#" + id).addEventListener("input", onLightInput));
  $("#btnLightApply").addEventListener("click", applyLight);
  $("#btnLightReload").addEventListener("click", async () => { stopTour(false); await loadState(); toast("已从键盘重新读取"); });
  $("#btnLightTour").addEventListener("click", () => {
    if (tourTimer) { stopTour(true); toast("已停止巡览"); }
    else { startTour(); toast("开始巡览：每 4 秒切换一种效果"); }
  });

  $("#btnCalAll").addEventListener("click", startCalibAll);
  $("#btnCalAbort").addEventListener("click", abortCalibAll);
  $("#btnCalKey").addEventListener("click", calibSingleKey);

  $("#setPolling").addEventListener("change", async () => {
    try {
      const r = await api("/api/settings/polling", { value: +$("#setPolling").value });
      S.snap.polling = r.value; renderInfoTable(); toast(`回报率已设为 ${r.value} kHz`); refreshLogs();
    } catch (e) { toast("设置失败：" + e.message, "err"); }
  });
  $("#setDebounce").addEventListener("input", () => { $("#setDebounceOut").textContent = $("#setDebounce").value; });
  $("#setDebounce").addEventListener("change", async () => {
    try {
      const r = await api("/api/settings/debounce", { value: +$("#setDebounce").value });
      S.snap.debounce = r.value; renderInfoTable(); toast(`去抖已设为 ${r.value}`); refreshLogs();
    } catch (e) { toast("设置失败：" + e.message, "err"); }
  });
  $("#btnSleepApply").addEventListener("click", async () => {
    try {
      const r = await api("/api/settings/sleep", { light_off: +$("#setLightOff").value, sleep: +$("#setSleep").value });
      if (r.sleep) { S.snap.sleep = r.sleep; $("#setLightOff").value = r.sleep[0]; $("#setSleep").value = r.sleep[1]; }
      renderInfoTable(); toast("休眠设置已保存"); refreshLogs();
    } catch (e) { toast("设置失败：" + e.message, "err"); }
  });
  $("#btnResetKeys").addEventListener("click", async () => {
    if (!confirm("将把全部 82 键的触发行程恢复为 1.8 mm 并关闭 RT，同时清除静止基线（自动重新学习）。\n此操作不可撤销，确定继续？")) return;
    try {
      await api("/api/keys/reset", {});
      await loadState();
      toast("已恢复默认触发参数");
    } catch (e) { toast("重置失败：" + e.message, "err"); }
  });
  $("#btnBackup").addEventListener("click", async () => {
    if (window.LZ75_PORTABLE) {
      try {
        const data = await api("/api/backup");
        const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "lz75-backup.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
        toast("备份已导出（下载 lz75-backup.json）");
      } catch (e) { toast("导出失败：" + e.message, "err"); }
      return;
    }
    window.location.href = "/api/backup";
  });
  $("#fileRestore").addEventListener("change", async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.format !== "lz75-backup-v1") throw new Error("不是 LZ75 驱动导出的备份文件");
      if (!confirm(`备份时间：${data.created_at}\n设备：${data.device}\n\n将用备份内容覆盖当前键盘的触发参数与设置，确定继续？`)) { ev.target.value = ""; return; }
      const r = await api("/api/restore", data);
      await loadState();
      toast(`已恢复备份（${r.keys} 个按键设置）`);
    } catch (e) { toast("恢复失败：" + e.message, "err"); }
    ev.target.value = "";
  });

  $("#connPill").addEventListener("click", async () => {
    if (window.LZ75_PORTABLE) {
      try {
        if (S.connected) {
          await api("/api/disconnect", {});
          toast("已断开键盘");
          await loadState();
        } else {
          await api("/api/connect", {});
          await loadState();
          if (S.connected) toast("已连接键盘");
        }
      } catch (e) { toast("连接失败：" + e.message, "err"); }
      return;
    }
    try {
      if (S.connected) {
        await api("/api/disconnect", {});
      }
      await api("/api/connect", {});
      toast("正在重新连接…");
      setTimeout(loadState, 350);
    } catch (e) { toast("连接失败：" + e.message, "err"); }
  });
}

function switchTab(tab) {
  if (S.tab === "travel" && tab !== "travel" && S.travel.monitoring) setMonitor(false);
  if (S.tab === "light" && tab !== "light" && tourTimer) stopTour(true);
  S.tab = tab;
  if (location.hash.replace("#", "") !== tab) history.replaceState(null, "", "#" + tab);
  $$("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  $$(".tab-page").forEach(p => p.classList.toggle("active", p.id === "tab-" + tab));
  if (tab === "settings") { renderInfoTable(); refreshLogs(); }
  if (tab === "act") renderActBoard();
  if (tab === "light") { /* keep drafts */ }
}

window.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  loadState().then(() => {
    const h = location.hash.replace("#", "");
    if (["act", "travel", "light", "settings"].includes(h) && h !== "act") switchTab(h);
  });
  setInterval(() => { if (S.connected) refreshLogs(); }, 8000);
});

// @ts-nocheck — DOM glue. The typed, tested logic lives in the sibling modules.
// Aggy Exegesis: one codebase, two builds.
//   web build      → static site / installable PWA; calls providers with fetch,
//                    in-browser Whisper, IndexedDB, normal downloads.
//   artifact build → single HTML file published as a Claude Artifact; uses the
//                    viewer's Claude account (sample), the desktop app's curl and
//                    files (desktop), and the downloads capability.
import "./style.css";
import { BUCKET_GROUPS, RAPID_BUCKETS, bucketLabel, bucketsFor, deletePoint, emptyPoints, filterPoints, newPoint, parsePoints, shotName, updatePoint } from "./points";
import { applyDraft, emptyReview, fmtStamp, parseReview, renderPage, sectionBuckets, unreviewedDrafts } from "./review";
import { chooseSlug, hookLine, itchComment, normalizeSiteBase, renderIndex, reviewUrl, upsertEntry } from "./publish";
import { enqueue, fmtDate, newSessionId, nextInQueue, parseQueue, searchRows, toRows } from "./library";
import { clipFileName, fmtBytes, gradientFrom, lengthWarnings, planClip, FALLBACK_GRADIENT } from "./clip";
import { chunkRanges } from "./transcript";
import { exegesisBuckets, exegesisPrompt, parseExegesis, reviewMarkdown } from "./exegesis";
import {
  BROWSER_MODELS, ROLES, RP, TP, apiErrorText, browserEta, encodeTrack, guessRoles, keepTracks, parseAssembly, parseDeepgram,
  parseEleven, parseOpenAI, parseSubs, parseTranscriptFile, toSRT, transcribeTrack,
} from "./providers";
import { cutClip, encodeClip, extractAudio, grabFrame, probe, remuxToMp4, sampleColors } from "./media";
import { zip } from "./zip";
import { idb, persistStorage } from "./store";

const ARTIFACT = import.meta.env.MODE === "artifact";
// Build-time guard so the artifact build drops in-browser Whisper (and its worker) entirely.
const loadWhisper = () => (import.meta.env.MODE === "artifact" ? Promise.reject(new Error("In-browser Whisper isn't available inside Claude.")) : import("./local-whisper"));

/* ============================ helpers ============================ */
const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const fmt = (sec) => fmtStamp(sec);
function parseTime(str) {
  const p = String(str).trim().split(":").map(Number);
  if (!p.length || p.length > 3 || p.some(isNaN)) return null;
  return p.reduce((a, v) => a * 60 + v, 0);
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rid = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, "_").replace(/^\.+/, "").trim() || "video";
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "clip";
const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
const dirname = (p) => p.replace(/\/[^/]*$/, "");
const errText = (e) => (e && (e.message || e.text) ? String(e.message || e.text) : String(e));
const isCancel = (e) => S.cancel.cancelled || /^Cancelled$/.test(errText(e)) || e?.name === "AbortError" || e?.code === "cancelled";
const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

/* ============================ state ============================ */
const DEFAULTS = {
  tProv: ARTIFACT ? "groq" : "browser", tKeys: {}, tModels: {}, tUrl: "", tLang: "", bModel: "Xenova/whisper-base",
  rProv: ARTIFACT ? "account" : "gemini", rKeys: {}, rModels: {}, rBases: {},
  style: "dev", length: "standard", presets: [10, 15, 30, 60], clipMode: "lossless", clipAudio: "commentary", socialsBg: "fit",
  outDir: "~/Videos/Aggy Exegesis", localPreset: "wcpp", localCmd: "", audioFmt: "wav", site: "", pinBucket: "character",
};
const fresh = () => ({
  sid: null, file: null, name: "", base: "", size: 0, duration: 0, res: "", width: 0, height: 0, tracks: [], roles: {}, audioTrack: 1, trackManual: false,
  segments: [], markers: [], clips: [], chapters: [], points: emptyPoints(), rv: emptyReview(), mode: "full",
  title: "", event: "", notes: "", date: "", tr: null,
});
const S = {
  settings: structuredClone(DEFAULTS), ...fresh(),
  objUrl: null, inPt: null, outPt: null, tab: "T", busy: null, cancel: { conv: null, cancelled: false }, proc: null, abort: null,
  pipe: { extract: "idle", transcribe: "idle", draft: "idle" }, prog: 0, status: "Ready.",
  previewEnd: null, markerAt: null, sampleDenied: false, loaded: false, ptFilter: "", warnedClean: false, pendingOpen: null,
};
const P = { sample: null, dl: null, desktop: null, perm: "unavailable", install: null, os: "", home: "", ready: false, webgpu: null, pwa: null };
const hasFs = () => !!(P.desktop && P.desktop.fs);
const fileCache = new Map(); // session id → File (this page's lifetime only)
let sessionsCache = []; // last loaded session records (library)
let queue = [];
let dirHandle = null; // web: File System Access folder
const video = $("video");

/* ============================ settings storage ============================ */
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
const SETTINGS_PATH = "~/.aggy-exegesis/settings.json";
const LOCAL = {
  wcpp: { cmd: 'whisper-cli -m "~/whisper-models/ggml-base.en.bin" -f "{audio}" -osrt -of "{outbase}"', fmt: "wav" },
  fw: { cmd: 'whisper-ctranslate2 "{audio}" --model small --output_format srt --output_dir "{outdir}"', fmt: "ogg" },
  ow: { cmd: 'whisper "{audio}" --model small --output_format srt --output_dir "{outdir}"', fmt: "ogg" },
};
function expand(p) {
  p = String(p || "");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = P.home + p.slice(1);
  return norm(p);
}
const expandTpl = (t) => t.replace(/(^|[\s"'=])~\//g, (m, a) => a + P.home + "/");
function mergeSettings(saved) {
  const d = structuredClone(DEFAULTS);
  if (!saved || typeof saved !== "object") return d;
  for (const k of Object.keys(d)) if (saved[k] !== undefined) d[k] = saved[k];
  if (!Array.isArray(d.presets) || d.presets.length !== 4) d.presets = DEFAULTS.presets.slice();
  for (const k of ["tKeys", "tModels", "rKeys", "rModels", "rBases"]) if (!d[k] || typeof d[k] !== "object") d[k] = {};
  if (!TP[d.tProv] || (ARTIFACT && d.tProv === "browser") || (!ARTIFACT && d.tProv === "local")) d.tProv = DEFAULTS.tProv;
  if (!RP[d.rProv] || (!ARTIFACT && d.rProv === "account")) d.rProv = DEFAULTS.rProv;
  if (!BROWSER_MODELS.some((m) => m.id === d.bModel)) d.bModel = DEFAULTS.bModel;
  if (!d.localCmd) d.localCmd = LOCAL.wcpp.cmd;
  return d;
}
async function loadSettings() {
  let saved = null;
  if (hasFs()) { try { saved = JSON.parse(await P.desktop.fs.readFile(expand(SETTINGS_PATH), "utf8")); } catch { /* none yet */ } }
  if (!saved) { const raw = lsGet("rd:settings"); if (raw) { try { saved = JSON.parse(raw); } catch {} } }
  S.settings = mergeSettings(saved);
}
let setTimer = 0;
function saveSettings() {
  clearTimeout(setTimer);
  setTimer = setTimeout(async () => {
    const json = JSON.stringify(S.settings, null, 2);
    if (hasFs()) {
      try { const p = expand(SETTINGS_PATH); await P.desktop.fs.mkdir(dirname(p), { recursive: true }); await P.desktop.fs.writeFile(p, json); return; }
      catch (e) { toast("Couldn't save the settings file: " + errText(e), "error"); }
    }
    if (!lsSet("rd:settings", json)) toast("This browser blocked saving settings. They'll be forgotten when you close the tab.", "error");
  }, 300);
}

/* ============================ sessions (IndexedDB) ============================ */
function record() {
  return {
    id: S.sid, title: S.title, event: S.event, date: S.date, mode: S.mode, fileName: S.name, size: S.size, duration: S.duration, res: S.res,
    width: S.width, height: S.height, tracks: S.tracks, roles: S.roles, audioTrack: S.audioTrack, trackManual: S.trackManual,
    segments: S.segments, markers: S.markers, clips: S.clips.map((c) => ({ ...c, progress: undefined, status: c.status === "saving" ? (c.file ? "saved" : "ready") : c.status })),
    chapters: S.chapters, points: S.points, review: S.rv, notes: S.notes, tr: S.tr, updated: new Date().toISOString(),
  };
}
let persistTimer = 0;
function schedulePersist() {
  if (!S.sid || !S.loaded) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistNow, 800);
}
async function persistNow() {
  clearTimeout(persistTimer);
  if (!S.sid || !S.loaded) return;
  const ok = await idb.put("sessions", S.sid, record());
  if (!ok && !S.warnedStore) { S.warnedStore = true; toast("This browser won't let the app save your work (private window or storage blocked). Use Library → Export this project to keep it.", "error"); }
  if (hasFs() && (S.segments.length || S.points.points.length)) { try { await writeOut("project.json", JSON.stringify(record(), null, 2)); } catch { /* quiet */ } }
}
async function allSessions() {
  sessionsCache = (await idb.all("sessions")).filter((r) => r && r.id);
  return sessionsCache;
}
function summaryOf(r) {
  return {
    id: r.id,
    session: JSON.stringify({ id: r.id, title: r.title, event: r.event, recording_path: r.fileName, date: r.date, mode: r.mode, mic_track: r.audioTrack || 2, duration: r.duration || 0 }),
    points: JSON.stringify(r.points || emptyPoints()),
    review: JSON.stringify(r.review || emptyReview()),
    transcribed: !!(r.segments && r.segments.length),
    partial_transcript: !!(r.tr && Object.keys(r.tr.done || {}).length && !(r.segments || []).length),
    recording_exists: fileCache.has(r.id),
  };
}
function libraryRows() { return toRows(sessionsCache.map(summaryOf)); }
async function createSession(file) {
  const all = await allSessions();
  const id = newSessionId(file.name, new Date(), new Set(all.map((r) => r.id)));
  const base = file.name.replace(/\.[^.]+$/, "");
  const rec = { ...fresh(), id, title: base.replace(/[_]+/g, " "), date: new Date().toISOString(), fileName: file.name, size: file.size, points: emptyPoints(), review: emptyReview() };
  // Carry over work from the earlier single-file version (localStorage, keyed by name + size).
  const legacy = lsGet(`rd:${file.name}:${file.size}`);
  if (legacy) {
    try {
      const d = JSON.parse(legacy);
      Object.assign(rec, { segments: d.segments || [], markers: d.markers || [], clips: d.clips || [], chapters: d.chapters || [], notes: d.notes || "" });
      if (d.gameTitle) rec.title = d.gameTitle;
      if (d.review) rec.notes = (rec.notes ? rec.notes + "\n\n" : "") + "Earlier draft (from the old version):\n" + d.review;
    } catch { /* ignore */ }
  }
  delete rec.sid;
  await idb.put("sessions", id, rec);
  sessionsCache.push(rec);
  return id;
}
async function findSessionFor(file) {
  const all = await allSessions();
  return all.filter((r) => r.fileName === file.name && r.size === file.size).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]?.id || null;
}
async function loadQueue() { queue = parseQueue(JSON.stringify((await idb.get("kv", "queue")) || [])); }
const saveQueue = () => idb.put("kv", "queue", queue);

/* ============================ saving files ============================ */
const projDir = () => `${expand(S.settings.outDir)}/${safeName(S.base || S.title)}`;
async function writeOut(name, data) {
  const path = `${projDir()}/${name}`;
  await P.desktop.fs.mkdir(dirname(path), { recursive: true });
  await P.desktop.fs.writeFile(path, data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data);
  return path;
}
async function writeDir(name, blob) {
  if (await dirHandle.queryPermission?.({ mode: "readwrite" }) !== "granted") {
    if (await dirHandle.requestPermission?.({ mode: "readwrite" }) !== "granted") throw new Error("permission to the folder was not given");
  }
  let dir = await dirHandle.getDirectoryHandle(safeName(S.base || S.title), { create: true });
  const parts = name.split("/");
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
}
function anchorDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: filename, style: "display:none" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** Save a file the user asked for. `name` may contain a sub-folder ("clips/x.mp4"). Returns a label for the toast. */
async function saveOut(name, data, mime, quiet) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime || "application/octet-stream" });
  const flat = name.split("/").pop();
  try {
    if (hasFs()) {
      const path = await writeOut(name, blob);
      if (!quiet) toast("Saved " + flat, "ok", { label: "Show in folder", fn: () => P.desktop.shell.showItemInFolder(path) });
      return path;
    }
    if (ARTIFACT) {
      if (!P.dl) throw new Error("saving files isn't available in this view");
      await P.dl.save({ filename: flat, data: blob });
      if (!quiet) toast("Saved " + flat);
      return flat;
    }
    if (dirHandle) {
      try {
        await writeDir(name, blob);
        if (!quiet) toast(`Saved ${flat} into ${dirHandle.name}/${safeName(S.base || S.title)}`, "ok");
        return flat;
      } catch (e) { toast(`Couldn't write into the folder (${errText(e)}), so it's downloading instead.`, "error"); }
    }
    anchorDownload(flat, blob);
    if (!quiet) toast("Downloading " + flat);
    return flat;
  } catch (e) {
    toast(`Couldn't save ${flat}: ${errText(e)}`, "error");
    throw e;
  }
}

/* ============================ platform ============================ */
async function initPlatform() {
  if (ARTIFACT) {
    for (let i = 0; i < 30 && !window.claude?.use; i++) await sleep(100);
    if (window.claude?.use) {
      const get = async (n) => { try { return await window.claude.use(n); } catch { return null; } };
      [P.sample, P.dl, P.desktop] = await Promise.all([get("sample"), get("downloads"), get("desktop")]);
    }
  } else {
    if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("./sw.js").catch(() => {});
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); P.pwa = e; renderMode(); });
    addEventListener("appinstalled", () => { P.pwa = null; renderMode(); toast("Installed. Open Aggy Exegesis from your apps any time.", "ok"); });
    persistStorage();
    try { dirHandle = (await idb.get("kv", "dir")) || null; } catch { dirHandle = null; }
  }
  await refreshDesktop();
  P.ready = true;
  hasWebGPUCheck();
  renderAll();
  drawDockIcon();
}
async function hasWebGPUCheck() {
  if (ARTIFACT) return;
  try { const gpu = navigator.gpu; P.webgpu = !!gpu && !!(await gpu.requestAdapter()); } catch { P.webgpu = false; }
  renderHw(); renderSettingsFields();
}
async function refreshDesktop() {
  const d = P.desktop;
  if (d) {
    try { P.os = await d.os.platform(); } catch {}
    try { P.perm = await d.permissions.state("full-access"); } catch { P.perm = "unavailable"; }
    try { P.install = d.install ? await d.install.state() : null; } catch { P.install = null; }
    if (d.fs) { try { P.home = norm(await d.os.homedir()); } catch {} }
  }
  await loadSettings();
  renderMode(); renderSettingsFields(); renderClipbar();
}
function drawDockIcon() {
  try {
    const d = P.desktop; if (!d?.app?.dock?.setIcon) return;
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#0c0d11"; g.beginPath(); g.roundRect(8, 8, 240, 240, 54); g.fill();
    g.fillStyle = "#15171e"; g.beginPath(); g.roundRect(28, 28, 200, 200, 40); g.fill();
    g.strokeStyle = "#f472b6"; g.lineWidth = 11; g.lineJoin = "round";
    g.beginPath(); g.roundRect(44, 56, 168, 108, 14); g.stroke();
    g.lineWidth = 9; g.beginPath(); g.moveTo(80, 56); g.lineTo(80, 164); g.moveTo(176, 56); g.lineTo(176, 164); g.stroke();
    g.fillStyle = "#f472b6";
    [[100, 36], [118, 62], [136, 24], [154, 50]].forEach(([x, h]) => { g.beginPath(); g.roundRect(x - 5, 110 - h / 2, 9, h, 4); g.fill(); });
    g.beginPath(); g.moveTo(96, 176); g.lineTo(130, 176); g.lineTo(96, 214); g.closePath(); g.fill();
    Promise.resolve(d.app.dock.setIcon(c.toDataURL("image/png"))).catch(() => {});
  } catch {}
}
function setNotice(text, btnLabel, fn) {
  $("notice").hidden = !text;
  $("noticeTxt").textContent = text || "";
  const b = $("noticeBtn");
  b.hidden = !btnLabel;
  b.textContent = btnLabel || "";
  b.onclick = fn || null;
}
function renderMode() {
  const chip = $("modeChip"); let txt, cls = "";
  if (!ARTIFACT) {
    const standalone = matchMedia("(display-mode: standalone)").matches;
    txt = standalone ? "Installed app" : "Web app"; cls = "ok";
    $("installBtn").hidden = !P.pwa; $("installBtn").textContent = "Install app";
    $("permBtn").hidden = true;
  } else {
    if (hasFs()) { txt = "Claude desktop app · full access"; cls = "ok"; }
    else if (P.desktop && P.perm === "prompt") { txt = "Claude · permission needed"; cls = "warn"; }
    else if (P.desktop && P.perm === "denied") { txt = "Claude · access denied"; cls = "warn"; }
    else txt = "Inside Claude (browser)";
    $("permBtn").hidden = !(P.desktop && !hasFs() && (P.perm === "prompt" || P.perm === "denied"));
    $("permBtn").textContent = P.perm === "denied" ? "Manage permissions" : "Allow file & command access";
    $("installBtn").hidden = !(P.desktop && !hasFs() && P.install === "available");
    if (!hasFs() && !S.pendingNotice && !S.file && $("main").hidden)
      setNotice("Inside Claude in a browser, transcription services and saving to folders need the Claude desktop app (install this page as an app from there). You can still import subtitles, pin points, draft the review with your Claude account and save clips.");
    else if (hasFs() && $("noticeTxt").textContent.startsWith("Inside Claude")) setNotice("");
  }
  chip.className = "chip " + cls; $("modeTxt").textContent = txt;
}
$("permBtn").addEventListener("click", () => {
  const d = P.desktop; if (!d) return;
  const p = P.perm === "denied" ? d.permissions.manage() : d.permissions.request(["full-access"]);
  Promise.resolve(p).then(async () => {
    try { P.desktop = (await window.claude.use("desktop")) || d; } catch {}
    await refreshDesktop(); renderAll();
    if (hasFs()) toast("File & command access enabled.", "ok");
  }).catch((e) => toast(errText(e), "error"));
});
$("installBtn").addEventListener("click", () => {
  if (!ARTIFACT) {
    if (!P.pwa) return;
    P.pwa.prompt();
    P.pwa.userChoice?.finally(() => { P.pwa = null; renderMode(); });
    return;
  }
  try { Promise.resolve(P.desktop.install.request()).catch((e) => toast(errText(e), "error")); } catch (e) { toast(errText(e), "error"); }
});

/* ============================ toasts / ui utils ============================ */
function toast(msg, kind, action) {
  const t = el("div", { class: "toast" + (kind === "error" ? " error" : ""), role: kind === "error" ? "alert" : "status" }, el("span", { text: msg }));
  if (action) t.append(el("button", { type: "button", text: action.label, onclick: () => { action.fn(); t.remove(); } }));
  t.append(el("button", { type: "button", text: "×", "aria-label": "Dismiss", onclick: () => t.remove() }));
  $("toasts").append(t);
  setTimeout(() => t.remove(), kind === "error" ? 12000 : 5000);
}
/** Two-step confirm built into the button itself (the artifact viewer has no confirm()). */
function confirmClick(btn, label, fn) {
  if (btn.dataset.arm) { delete btn.dataset.arm; btn.textContent = btn.dataset.orig; fn(); return; }
  btn.dataset.orig = btn.textContent; btn.dataset.arm = "1"; btn.textContent = label;
  setTimeout(() => { if (btn.dataset.arm) { delete btn.dataset.arm; btn.textContent = btn.dataset.orig; } }, 4000);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied."); return; } catch {}
  const ta = el("textarea", { style: "position:fixed;opacity:0" }); ta.value = text; document.body.append(ta); ta.select();
  try { document.execCommand("copy"); toast("Copied."); } catch { toast("Copy failed. Select the text and copy it by hand.", "error"); }
  ta.remove();
}
/** Show "why" text (and an optional fix button) under a disabled control. */
function why(box, text, fixLabel, fix) {
  box.hidden = !text;
  box.textContent = text || "";
  if (text && fixLabel) box.append(el("button", { class: "btn sm", type: "button", text: fixLabel, onclick: fix }));
}

/* ============================ http ============================ */
const SPAWN_ERR = (e) => /ENOENT/.test(errText(e)) ? new Error("curl isn't installed or isn't on PATH. Windows 10+ and macOS include it; on Linux install it with your package manager.") : e;
function spawnCollect(cmd, args) {
  return new Promise((resolve, reject) => {
    let out = "", err = "", p;
    try { p = P.desktop.childProcess.spawn(cmd, args, {}); } catch (e) { reject(SPAWN_ERR(e)); return; }
    S.proc = p;
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("error", (e) => reject(SPAWN_ERR(e)));
    p.on("close", (code) => { if (S.proc === p) S.proc = null; resolve({ code, stdout: out, stderr: err }); });
  });
}
async function tmpDir() {
  const t = norm(await P.desktop.os.tmpdir()) + "/aggy-exegesis";
  await P.desktop.fs.mkdir(t, { recursive: true });
  return t;
}
const useCurl = () => ARTIFACT && !!(P.desktop?.fs && P.desktop?.childProcess);
/**
 * One HTTP request. form entries are [name, string] or [name, {blob, filename, type}];
 * body is a Blob. Inside Claude it goes through curl (page fetch is blocked there).
 */
async function http({ url, method = "POST", headers = {}, json, form, body, contentType }) {
  if (S.cancel.cancelled) throw new Error("Cancelled");
  if (useCurl()) {
    const d = P.desktop, tmp = await tmpDir(), id = rid(), files = [];
    const tmpFile = async (blob, ext) => { const f = `${tmp}/${ext}-${id}-${files.length}`; files.push(f); await d.fs.writeFile(f, new Uint8Array(await blob.arrayBuffer())); return f; };
    try {
      const hf = `${tmp}/h-${id}.txt`; files.push(hf);
      await d.fs.writeFile(hf, Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\n") + "\n");
      const args = ["-sS", "-X", method, url, "-H", "@" + hf];
      if (json !== undefined) {
        const bf = await tmpFile(new Blob([JSON.stringify(json)]), "b");
        args.push("-H", "Content-Type: application/json", "--data-binary", "@" + bf);
      } else if (form) {
        for (const [n, v] of form) {
          if (typeof v === "string") args.push("--form-string", `${n}=${v}`);
          else args.push("-F", `${n}=@${await tmpFile(v.blob, "f")};type=${v.type};filename=${v.filename}`);
        }
      } else if (body) {
        args.push("-H", "Content-Type: " + (contentType || "application/octet-stream"), "--data-binary", "@" + (await tmpFile(body, "d")));
      }
      args.push("-w", "\n__HTTP__%{http_code}", "--max-time", "3600");
      const r = await spawnCollect("curl", args);
      if (S.cancel.cancelled) throw new Error("Cancelled");
      const i = r.stdout.lastIndexOf("\n__HTTP__");
      if (i < 0) throw new Error((r.stderr || "").trim().slice(-400) || `curl failed (exit ${r.code})`);
      return { status: parseInt(r.stdout.slice(i + 9), 10) || 0, text: r.stdout.slice(0, i) };
    } finally {
      for (const f of files) { try { await d.fs.rm(f, { force: true }); } catch {} }
    }
  }
  const init = { method, headers: { ...headers }, signal: S.abort?.signal };
  if (json !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(json); }
  else if (form) {
    const fd = new FormData();
    for (const [n, v] of form) typeof v === "string" ? fd.append(n, v) : fd.append(n, v.blob, v.filename);
    init.body = fd;
  } else if (body) { init.headers["Content-Type"] = contentType || "application/octet-stream"; init.body = body; }
  let r;
  try { r = await fetch(url, init); } catch (e) {
    if (isCancel(e)) throw new Error("Cancelled");
    const host = (() => { try { return new URL(url).host; } catch { return url; } })();
    if (ARTIFACT) throw new Error("Inside Claude, online services only work from the Claude desktop app with file & command access. Install this page as an app there, or use your Claude account and imported subtitles.");
    throw new Error(`Couldn't reach ${host} from the browser. Either your connection dropped or this provider doesn't accept requests from web pages. Try again, or pick another provider in Settings (Groq, OpenAI and Gemini work from the browser).`);
  }
  return { status: r.status, text: await r.text() };
}
function okOrThrow(r) { if (r.status < 200 || r.status >= 300) throw new Error(apiErrorText(r.status, r.text)); return r; }
function parseJson(r, who) { try { return JSON.parse(r.text); } catch { throw new Error(`${who} sent back something that isn't JSON: ${r.text.slice(0, 200)}`); } }

/* ============================ providers ============================ */
const tModel = () => S.settings.tModels[S.settings.tProv] ?? TP[S.settings.tProv].model ?? "";
const tKey = () => S.settings.tKeys[S.settings.tProv] || "";
const rModel = () => S.settings.rModels[S.settings.rProv] || RP[S.settings.rProv].model || "";
const rBase = () => (S.settings.rBases[S.settings.rProv] ?? RP[S.settings.rProv].base ?? "").replace(/\/+$/, "");
const rKey = () => S.settings.rKeys[S.settings.rProv] || "";
const tAvailable = (k) => (k === "browser" ? !ARTIFACT : k === "local" ? ARTIFACT : true);

async function tOpenAIKind(prov, pc) {
  const s = S.settings, url = prov.custom ? s.tUrl : prov.url;
  if (!url) throw new Error("Set the endpoint URL in Settings.");
  if (!/^https?:\/\//.test(url)) throw new Error("The endpoint URL must start with https://");
  if (!tModel()) throw new Error("Set a transcription model in Settings.");
  const form = [["file", { blob: pc.blob, filename: "audio.ogg", type: "audio/ogg" }], ["model", tModel()]];
  if (!prov.noFmt) form.push(["response_format", "verbose_json"]);
  form.push([prov.gran || "timestamp_granularities[]", "segment"]);
  if (s.tLang) form.push(["language", s.tLang]);
  const r = okOrThrow(await http({ url, headers: tKey() ? { Authorization: "Bearer " + tKey() } : {}, form }));
  return parseOpenAI(parseJson(r, prov.short), pc.offset, pc.dur);
}
async function tDeepgram(pc) {
  let url = `https://api.deepgram.com/v1/listen?model=${encodeURIComponent(tModel() || "nova-3")}&smart_format=true&punctuate=true&utterances=true`;
  url += S.settings.tLang ? `&language=${encodeURIComponent(S.settings.tLang)}` : "&detect_language=true";
  const r = okOrThrow(await http({ url, headers: { Authorization: "Token " + tKey() }, body: pc.blob, contentType: "audio/ogg" }));
  return parseDeepgram(parseJson(r, "Deepgram"), pc.offset, pc.dur);
}
async function tAssembly(pc) {
  const H = { authorization: tKey() };
  const up = okOrThrow(await http({ url: "https://api.assemblyai.com/v2/upload", headers: H, body: pc.blob, contentType: "application/octet-stream" }));
  const body = { audio_url: parseJson(up, "AssemblyAI").upload_url };
  if (S.settings.tLang) body.language_code = S.settings.tLang; else body.language_detection = true;
  const id = parseJson(okOrThrow(await http({ url: "https://api.assemblyai.com/v2/transcript", headers: H, json: body })), "AssemblyAI").id;
  for (;;) {
    if (S.cancel.cancelled) throw new Error("Cancelled");
    await sleep(3000);
    const j = parseJson(okOrThrow(await http({ url: `https://api.assemblyai.com/v2/transcript/${id}`, method: "GET", headers: H })), "AssemblyAI");
    if (j.status === "completed") break;
    if (j.status === "error") throw new Error(j.error || "AssemblyAI couldn't transcribe this audio.");
    setProg(null, `AssemblyAI is working (${j.status})…`);
  }
  const sr = okOrThrow(await http({ url: `https://api.assemblyai.com/v2/transcript/${id}/sentences`, method: "GET", headers: H }));
  return parseAssembly(parseJson(sr, "AssemblyAI"), pc.offset);
}
async function tEleven(pc) {
  const form = [["model_id", tModel() || "scribe_v1"], ["file", { blob: pc.blob, filename: "audio.ogg", type: "audio/ogg" }]];
  if (S.settings.tLang) form.push(["language_code", S.settings.tLang]);
  const r = okOrThrow(await http({ url: "https://api.elevenlabs.io/v1/speech-to-text", headers: { "xi-api-key": tKey() }, form }));
  return parseEleven(parseJson(r, "ElevenLabs"), pc.offset, pc.dur);
}
async function tLocalCmd(wavBlob) {
  const d = P.desktop, tmp = await tmpDir(), id = rid(), fmtA = S.settings.audioFmt === "ogg" ? "ogg" : "wav";
  const path = `${tmp}/a-${id}.${fmtA}`, outdir = `${tmp}/o-${id}`;
  try {
    await d.fs.writeFile(path, new Uint8Array(await wavBlob.arrayBuffer()));
    await d.fs.mkdir(outdir, { recursive: true });
    const cmd = expandTpl(S.settings.localCmd || LOCAL.wcpp.cmd).replaceAll("{audio}", path).replaceAll("{outdir}", outdir).replaceAll("{outbase}", `${outdir}/audio`);
    const r = await d.childProcess.exec(cmd, { timeout: 4 * 3600 * 1000 });
    if (S.cancel.cancelled) throw new Error("Cancelled");
    if (r.code !== 0) throw new Error(`The Whisper command failed (exit ${r.code}). Is it installed? See Settings for install help.\n` + (r.stderr || r.stdout || "").trim().slice(-600));
    let srt = null;
    try { srt = await d.fs.readFile(`${outdir}/audio.srt`, "utf8"); } catch {}
    if (srt == null) {
      const f = (await d.fs.readdir(outdir)).map((x) => (typeof x === "string" ? x : x.name)).find((n) => /\.srt$/i.test(n));
      if (!f) throw new Error("The Whisper command finished but wrote no .srt file.\n" + (r.stderr || "").trim().slice(-400));
      srt = await d.fs.readFile(`${outdir}/${f}`, "utf8");
    }
    return parseSubs(srt);
  } finally {
    for (const f of [path, outdir]) { try { await d.fs.rm(f, { recursive: true, force: true }); } catch {} }
  }
}

/* ============================ media / loading ============================ */
const fmtH = () => S.duration >= 3600;
async function addRecordings(files) {
  const ids = [];
  for (const f of files) {
    const id = (await findSessionFor(f)) || (await createSession(f));
    fileCache.set(id, f);
    ids.push(id);
  }
  queue = enqueue(queue, ids);
  await saveQueue();
  toast(`${files.length} recordings added to the demo-day queue.`, "ok");
  await openSession(ids[0], files[0]);
  renderLibrary();
}
async function loadFile(file, sid) {
  if (!file) return;
  const id = sid || (await findSessionFor(file)) || (await createSession(file));
  if (sid) {
    const rec = await idb.get("sessions", sid);
    if (rec && rec.fileName && (rec.fileName !== file.name || rec.size !== file.size))
      toast(`Heads up: this session was made from "${rec.fileName}", but you picked "${file.name}". Using it anyway.`);
  }
  fileCache.set(id, file);
  await openSession(id, file);
}
/** Switch to a session. With no file, its transcript/points/review still open; video features ask for the recording. */
async function openSession(id, file) {
  if (S.sid && S.loaded) await persistNow();
  const rec = await idb.get("sessions", id);
  if (!rec) { toast("That session is gone.", "error"); return; }
  file = file || fileCache.get(id) || null;
  if (S.objUrl) { URL.revokeObjectURL(S.objUrl); S.objUrl = null; }
  video.pause();
  Object.assign(S, fresh(), {
    sid: id, file, name: rec.fileName || "", base: (rec.fileName || rec.title || "video").replace(/\.[^.]+$/, ""), size: rec.size || 0,
    duration: rec.duration || 0, res: rec.res || "", width: rec.width || 0, height: rec.height || 0, tracks: rec.tracks || [], roles: rec.roles || {},
    audioTrack: rec.audioTrack || 1, trackManual: !!rec.trackManual, segments: rec.segments || [], markers: rec.markers || [],
    clips: (rec.clips || []).map((c) => ({ ...c, status: c.status === "saving" ? "ready" : c.status })), chapters: rec.chapters || [],
    points: parsePoints(JSON.stringify(rec.points || emptyPoints())), rv: parseReview(JSON.stringify(rec.review || emptyReview())),
    mode: rec.mode === "rapid" ? "rapid" : "full", title: rec.title || "", event: rec.event || "", notes: rec.notes || "", date: rec.date || new Date().toISOString(), tr: rec.tr || null,
  });
  S.inPt = S.outPt = null; S.loaded = false; S.pendingOpen = null; S.warnedClean = false;
  S.pipe = { extract: "idle", transcribe: S.segments.length ? "done" : "idle", draft: Object.keys(S.rv.sections).length ? "done" : "idle" };
  S.prog = 0; S.status = S.segments.length ? `Transcript has ${S.segments.length} lines.` : "Ready.";
  $("remuxBanner").hidden = true;
  $("empty").hidden = true; $("main").hidden = false;
  if (file) {
    S.objUrl = URL.createObjectURL(file); video.src = S.objUrl;
    setNotice("");
    try {
      const pr = await probe(file);
      const sameTracks = S.tracks.length === pr.tracks.length;
      S.duration = pr.duration || S.duration; S.width = pr.width; S.height = pr.height;
      if (pr.width) S.res = `${pr.width}×${pr.height}`;
      S.tracks = pr.tracks;
      if (!sameTracks || !Object.keys(S.roles).length) { S.roles = guessRoles(S.tracks); S.trackManual = false; }
      if (!S.trackManual || !S.tracks.some((t) => t.n === S.audioTrack)) S.audioTrack = transcribeTrack(S.tracks, S.roles);
    } catch (e) { toast("Couldn't read this file's structure (" + errText(e) + "). Playback may still work; transcribing and clips may not.", "error"); }
  } else {
    video.removeAttribute("src"); video.load();
    setNotice(`The recording for "${S.title || S.name}" isn't loaded. You can edit the transcript, points and review; pick the file to play it, transcribe or cut clips.`, `Pick ${S.name || "the recording"}`, () => { S.pendingOpen = S.sid; $("fileIn").click(); });
  }
  S.loaded = true;
  await persistNow();
  await allSessions();
  renderAll();
  if (S.segments.length || S.points.points.length) toast(`Opened "${S.title || S.name}". Your saved work is back.`);
}
video.addEventListener("loadedmetadata", () => {
  if (!S.duration && isFinite(video.duration)) S.duration = video.duration;
  if (!S.res && video.videoWidth) S.res = `${video.videoWidth}×${video.videoHeight}`;
  if (!S.width && video.videoWidth) { S.width = video.videoWidth; S.height = video.videoHeight; }
  if (S.file && !video.videoWidth) $("remuxBanner").hidden = false;
  renderFileInfo(); renderRoles(); requestDraw();
});
video.addEventListener("error", () => { if (S.file && video.getAttribute("src")) $("remuxBanner").hidden = false; });
$("remuxBtn").addEventListener("click", async () => {
  if (S.busy || !S.file) return;
  S.busy = "remux"; S.cancel = { conv: null, cancelled: false }; renderPipeline();
  try {
    const blob = await remuxToMp4(S.file, (p) => ($("remuxPct").textContent = Math.round(p * 100) + "%"), S.cancel);
    const t = video.currentTime;
    if (S.objUrl) URL.revokeObjectURL(S.objUrl);
    S.objUrl = URL.createObjectURL(blob); video.src = S.objUrl;
    $("remuxBanner").hidden = true; toast("Done. Playing the MP4 copy.", "ok");
    video.addEventListener("loadedmetadata", () => { video.currentTime = t; }, { once: true });
  } catch (e) { toast(isCancel(e) ? "Cancelled." : "Couldn't make a playable copy: " + errText(e) + ". Transcribing and clips still work.", isCancel(e) ? undefined : "error"); }
  finally { S.busy = null; renderPipeline(); }
});

/* ---- clips ---- */
const TARGETS = { orig: "Original (lossless)", discord: "Discord ≤19 MB", chan: "4chan ≤4 MB WebM (silent)", socials: "Socials ×3 (16:9, 9:16, 1:1)" };
let clipQueue = Promise.resolve();
function addClip(start, end, extra = {}) {
  start = clamp(start, 0, S.duration || Infinity); end = clamp(end, 0, S.duration || Infinity);
  if (end - start < 0.5) { toast("That clip would be empty. Move the playhead further in first.", "error"); return null; }
  const c = { id: rid(), start, end, title: "", status: "ready", target: "orig", ...extra };
  S.clips.push(c); changed("clips"); return c;
}
function needFile(what) {
  if (S.file) return true;
  toast(`Pick the recording first to ${what}.`, "error", { label: "Pick file", fn: () => { S.pendingOpen = S.sid; $("fileIn").click(); } });
  return false;
}
function exportClip(c) {
  if (!needFile("export clips")) return;
  c.status = "saving"; c.error = ""; c.progress = 0; renderClips();
  clipQueue = clipQueue.then(() => doExport(c));
  return clipQueue;
}
async function doExport(c) {
  try {
    const mode = c.audio || S.settings.clipAudio, known = S.tracks.length > 0, keep = keepTracks(mode, S.tracks, S.roles);
    if (mode === "clean" && known && !keep.length && !S.warnedClean) {
      S.warnedClean = true;
      toast("No track is marked Game only, so this clip has no audio. Record a separate game track in OBS (see OBS setup under Audio tracks).");
    }
    const tgt = c.target || "orig", range = { start: c.start, end: c.end };
    const tick = setInterval(() => renderClipProgress(c), 300);
    const saved = [];
    try {
      if (tgt === "orig") {
        const bytes = await cutClip(S.file, range, known ? keep : null, S.settings.clipMode === "lossless", (p) => (c.progress = p));
        const mmss = fmt(c.start).replace(/:/g, "-"), len = Math.round(c.end - c.start);
        const suffix = mode === "clean" ? "_clean" : mode === "commentary" ? "_vo" : "";
        const fname = (c.title ? `${slug(c.title)}_${mmss}` : `${safeName(S.base)}_${mmss}_${len}s`) + suffix + ".mp4";
        await saveOut("clips/" + fname, new Blob([bytes], { type: "video/mp4" }), "video/mp4", true);
        saved.push(`${fname} (${fmtBytes(bytes.byteLength)})`);
      } else {
        const w = S.width || video.videoWidth, h = S.height || video.videoHeight;
        if (!w || !h) throw new Error("couldn't read the video size");
        const jobs = planClip(c.end - c.start, w, h, tgt === "socials", S.settings.socialsBg)
          .filter((j) => (tgt === "discord" ? j.id === "discord" : tgt === "chan" ? j.id === "chan" : !["discord", "chan"].includes(j.id)));
        for (const wmsg of lengthWarnings(c.end - c.start, tgt === "socials")) if (tgt !== "discord") toast(wmsg);
        const grad = tgt === "socials" && S.settings.socialsBg === "gradient" ? gradientFrom(await sampleColors(S.file, c.start, c.end)) : FALLBACK_GRADIENT;
        const track = encodeTrack(mode, S.tracks, S.roles);
        for (const [i, job] of jobs.entries()) {
          const res = await encodeClip(S.file, job, range, { width: w, height: h }, track, grad, (p) => (c.progress = (i + p) / jobs.length));
          const fname = `${safeName(S.base)}_${clipFileName(c.start, c.end, job)}`;
          await saveOut("clips/" + fname, new Blob([res.bytes], { type: job.ext === "webm" ? "video/webm" : "video/mp4" }), null, true);
          saved.push(`${fname} (${fmtBytes(res.bytes.byteLength)}${res.attempts > 1 ? `, ${res.attempts} tries` : ""})`);
        }
      }
    } finally { clearInterval(tick); }
    c.status = "saved"; c.file = saved.join(", ");
    toast("Clip saved: " + saved.join(", "), "ok", hasFs() ? { label: "Show in folder", fn: () => P.desktop.shell.showItemInFolder(`${projDir()}/clips`) } : null);
  } catch (e) { c.status = "error"; c.error = errText(e); toast("Clip failed: " + c.error, "error"); }
  changed("clips");
}
const presetClip = (n) => {
  if (!needFile("cut clips")) return;
  const end = video.currentTime, c = addClip(end - n, end);
  if (c) exportClip(c);
};

/* ============================ playback / timeline ============================ */
const seek = (t) => { if (!S.file) return; video.currentTime = clamp(t, 0, S.duration || video.duration || 0); updateTime(); requestDraw(); };
function togglePlay() { if (!S.file) return; if (video.paused) video.play().catch(() => {}); else video.pause(); }
function updateTime() {
  $("tNow").textContent = fmt(video.currentTime || 0);
  $("tTot").textContent = fmt(S.duration);
  $("playBtn").textContent = video.paused ? "Play" : "Pause";
  updateCurSeg(video.currentTime || 0);
  if (S.previewEnd != null && video.currentTime >= S.previewEnd) { S.previewEnd = null; video.pause(); }
}
let raf = 0, loopOn = false;
function requestDraw() { if (!raf) raf = requestAnimationFrame(drawTL); }
function loop() { if (!video.paused && !video.ended) { $("tNow").textContent = fmt(video.currentTime); requestDraw(); requestAnimationFrame(loop); } else loopOn = false; }
video.addEventListener("play", () => { if (!loopOn) { loopOn = true; loop(); } updateTime(); });
video.addEventListener("pause", () => { S.previewEnd = null; updateTime(); requestDraw(); });
video.addEventListener("timeupdate", () => { updateTime(); requestDraw(); });
video.addEventListener("seeked", () => { updateTime(); requestDraw(); });
video.addEventListener("durationchange", () => { if (!S.duration && isFinite(video.duration)) { S.duration = video.duration; renderFileInfo(); } });
function drawTL() {
  raf = 0;
  const c = $("tl"), dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (!w) return;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const cs = getComputedStyle(document.documentElement), col = (n) => cs.getPropertyValue(n).trim();
  const D = S.duration || video.duration || 0; if (!D) return;
  const X = (t) => clamp((t / D) * w, 0, w);
  if (S.inPt != null || S.outPt != null) {
    const a = X(S.inPt ?? 0), b = X(S.outPt ?? D);
    g.globalAlpha = 0.22; g.fillStyle = col("--sel"); g.fillRect(a, 0, Math.max(2, b - a), h); g.globalAlpha = 1;
  }
  g.strokeStyle = col("--tl-tick"); g.globalAlpha = 0.5; g.lineWidth = 1; g.beginPath();
  for (const s of S.segments) { const x = Math.round(X(s.s)) + 0.5; g.moveTo(x, h * 0.62); g.lineTo(x, h * 0.78); }
  g.stroke(); g.globalAlpha = 1;
  g.fillStyle = col("--ok");
  for (const p of S.points.points) { g.beginPath(); g.arc(X(p.time), h * 0.45, 3, 0, Math.PI * 2); g.fill(); }
  for (const k of S.clips) {
    const a = X(k.start), b = Math.max(a + 3, X(k.end));
    if (k.status === "suggested") { g.strokeStyle = col("--mark"); g.lineWidth = 1.5; g.strokeRect(a + 0.5, h * 0.8, b - a, h * 0.16); }
    else { g.fillStyle = col("--accent"); g.globalAlpha = k.status === "error" ? 0.3 : 0.85; g.fillRect(a, h * 0.8, b - a, h * 0.16); g.globalAlpha = 1; }
  }
  g.fillStyle = col("--mark"); g.strokeStyle = col("--mark"); g.lineWidth = 1;
  for (const m of S.markers) {
    const x = Math.round(X(m.t)) + 0.5;
    g.beginPath(); g.moveTo(x, 4); g.lineTo(x, h * 0.6); g.stroke();
    g.beginPath(); g.moveTo(x - 5, 2); g.lineTo(x + 5, 2); g.lineTo(x, 12); g.closePath(); g.fill();
  }
  const px = Math.round(X(video.currentTime || 0)) + 0.5;
  g.strokeStyle = col("--accent"); g.lineWidth = 2; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke();
}
(() => {
  const c = $("tl"); let down = false;
  const at = (e) => { const r = c.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * (S.duration || video.duration || 0); };
  c.addEventListener("pointerdown", (e) => { down = true; c.setPointerCapture(e.pointerId); seek(at(e)); });
  c.addEventListener("pointermove", (e) => { if (down) seek(at(e)); });
  c.addEventListener("pointerup", () => (down = false));
  c.addEventListener("pointercancel", () => (down = false));
  c.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") { seek(video.currentTime - 5); e.preventDefault(); } if (e.key === "ArrowRight") { seek(video.currentTime + 5); e.preventDefault(); } });
})();
new ResizeObserver(requestDraw).observe($("tl"));

/* ============================ transcription ============================ */
function setProg(frac, text) {
  if (frac != null) S.prog = frac;
  if (text) S.status = text;
  renderPipeline(true);
}
/** Why the Transcribe button can't run right now (null = it can). Returns [text, fixLabel, fix]. */
function transcribeBlocker() {
  const s = S.settings, prov = TP[s.tProv];
  if (!S.file) return ["Pick the recording first.", "Pick file", () => { S.pendingOpen = S.sid; $("fileIn").click(); }];
  if (!S.tracks.length && S.duration) return ["This file has no audio track, so there's nothing to transcribe."];
  if (!tAvailable(s.tProv)) return [ARTIFACT ? "In-browser Whisper isn't available inside Claude. Pick another provider." : "The Whisper command option only works inside the Claude desktop app. Pick another provider.", "Settings", openSettings];
  if (ARTIFACT && !hasFs()) return ["Inside Claude, transcription services need the Claude desktop app with file & command access. You can import subtitles instead."];
  if (prov.kind === "local" && !hasFs()) return ["The Whisper command needs the Claude desktop app with file & command access."];
  if (!prov.nokey && !tKey()) return [`Add your ${prov.short} API key in Settings first${prov.keyUrl ? " (link next to the key box)" : ""}. Or pick "In-browser Whisper" for free, no key.`, "Open Settings", openSettings];
  if (prov.custom && !s.tUrl) return ["Set the endpoint URL for your custom provider in Settings.", "Open Settings", openSettings];
  return null;
}
async function runTranscribe() {
  if (S.busy) return;
  const block = transcribeBlocker();
  if (block) { toast(block[0], "error"); return; }
  const s = S.settings, prov = TP[s.tProv];
  const D = S.duration || video.duration || 0;
  if (!D) { toast("Couldn't work out how long the video is, so it can't be split for transcription.", "error"); return; }
  const model = prov.kind === "browser" ? s.bModel : tModel();
  const ranges = prov.kind === "local" ? [{ start: 0, end: D }] : chunkRanges(D, prov.chunk);
  // Resume: keep finished pieces if nothing that matters changed.
  const same = S.tr && S.tr.provider === s.tProv && S.tr.model === model && S.tr.track === S.audioTrack && S.tr.chunk === prov.chunk && S.tr.n === ranges.length;
  if (!same || S.tr.complete) S.tr = { provider: s.tProv, model, track: S.audioTrack, chunk: prov.chunk, n: ranges.length, done: {}, complete: false };
  const already = Object.keys(S.tr.done).length;
  if (already) toast(`Picking up where it stopped: ${already} of ${ranges.length} parts are already done.`);
  S.busy = "transcribe"; S.cancel = { conv: null, cancelled: false }; S.abort = new AbortController();
  S.pipe = { ...S.pipe, extract: "active", transcribe: "idle" }; S.prog = 0;
  renderPipeline();
  const t0 = performance.now(); let audioDone = 0;
  try {
    for (let i = 0; i < ranges.length; i++) {
      if (S.tr.done[i]) continue;
      const r = ranges[i], part = ranges.length > 1 ? ` (part ${i + 1} of ${ranges.length})` : "";
      const base = i / ranges.length, span = 1 / ranges.length;
      S.pipe.extract = "active"; S.pipe.transcribe = i ? "active" : "idle";
      const wav = prov.kind === "browser" || (prov.kind === "local" && s.audioFmt !== "ogg");
      const data = await extractAudio(S.file, S.audioTrack, wav ? "wav" : "ogg", ranges.length > 1 ? r : null,
        (p) => setProg(base + span * 0.25 * p, `Extracting audio${part}… ${Math.round(p * 100)}%`), S.cancel);
      S.pipe.extract = "done"; S.pipe.transcribe = "active";
      const pc = { blob: new Blob([data], { type: wav ? "audio/wav" : "audio/ogg" }), offset: r.start, dur: r.end - r.start };
      setProg(base + span * 0.3, `Transcribing with ${prov.short}${part}…`);
      let segs;
      if (prov.kind === "browser") {
        const lw = await loadWhisper();
        segs = await lw.transcribeInBrowser(data, s.bModel, s.tLang, r.start, (msg, f) => setProg(f != null ? base + span * 0.3 * f : null, msg + part));
        audioDone += pc.dur;
        const el2 = (performance.now() - t0) / 1000, rate = audioDone / Math.max(1, el2);
        const left = (ranges.slice(i + 1).reduce((a, x) => a + x.end - x.start, 0)) / Math.max(0.01, rate);
        if (i + 1 < ranges.length) setProg(null, `Part ${i + 1} done. Running at ${rate.toFixed(1)}× real time — about ${Math.ceil(left / 60)} min left.`);
      } else if (prov.kind === "openai") segs = await tOpenAIKind(prov, pc);
      else if (prov.kind === "deepgram") segs = await tDeepgram(pc);
      else if (prov.kind === "assembly") segs = await tAssembly(pc);
      else if (prov.kind === "eleven") segs = await tEleven(pc);
      else segs = await tLocalCmd(pc.blob);
      if (S.cancel.cancelled) throw new Error("Cancelled");
      S.tr.done[i] = segs;
      S.segments = Object.keys(S.tr.done).sort((a, b) => a - b).flatMap((k) => S.tr.done[k]);
      changed("segments");
      await persistNow();
      setProg(base + span, null);
    }
    S.tr.complete = true;
    S.segments = Object.keys(S.tr.done).sort((a, b) => a - b).flatMap((k) => S.tr.done[k]).sort((a, b) => a.s - b.s);
    S.pipe.transcribe = "done";
    setProg(1, S.segments.length ? `Transcribed: ${S.segments.length} lines.` : "Transcribed, but no speech was found. Is the right audio track selected?");
    toast(S.segments.length ? `Transcript ready: ${S.segments.length} lines. Next: pin points or press "Begin the exegesis".` : "No speech found. Check the audio track (Voice/Mic track) and try again.", S.segments.length ? "ok" : "error");
    changed("segments");
    if (hasFs()) { try { await writeOut("transcript.srt", toSRT(S.segments)); } catch {} }
    setTab("T");
  } catch (e) {
    const cancelled = isCancel(e);
    for (const k of ["extract", "transcribe"]) if (S.pipe[k] === "active") S.pipe[k] = cancelled ? "idle" : "error";
    const done = Object.keys(S.tr?.done || {}).length;
    setProg(null, cancelled ? `Cancelled.${done ? ` ${done} part(s) are kept; press Transcribe to continue.` : ""}` : "Failed: " + errText(e).split("\n")[0]);
    if (!cancelled) toast(errText(e) + (done ? ` (${done} part(s) finished are kept — press Transcribe to continue.)` : ""), "error");
  } finally {
    S.busy = null; S.abort = null;
    await persistNow();
    renderPipeline();
  }
}
async function cancelBusy() {
  S.cancel.cancelled = true;
  try { S.cancel.conv?.cancel(); } catch {}
  try { S.proc?.kill(); } catch {}
  try { S.abort?.abort(); } catch {}
  if (!ARTIFACT && S.busy === "transcribe") { try { (await loadWhisper()).killWhisper(); } catch {} }
}

/* ============================ the exegesis (AI draft) ============================ */
function draftBlocker() {
  const rp = S.settings.rProv, prov = RP[rp];
  if (!S.segments.length && !S.markers.length && !S.points.points.length) return ["Transcribe (or import subtitles), or pin some points first — the AI needs something to read.", "Go to Transcribe", () => { setTab("T"); $("goBtn").scrollIntoView({ block: "center" }); }];
  if (rp === "account") {
    if (!ARTIFACT || !P.sample) return ["\"Claude — your account\" only works inside Claude. Pick another review AI in Settings.", "Open Settings", openSettings];
    if (S.sampleDenied) return ["You declined Claude account access for this page. Pick another review AI in Settings.", "Open Settings", openSettings];
    return null;
  }
  if (ARTIFACT && !hasFs()) return ["Inside Claude in a browser, only \"Claude — your account\" works for the review. Pick it in Settings.", "Open Settings", openSettings];
  if (!rModel()) return ["Set a model for this review AI in Settings.", "Open Settings", openSettings];
  if (prov.kind === "oai" && !rBase()) return ["Set the base URL for this review AI in Settings.", "Open Settings", openSettings];
  if (!prov.nokey && !rKey()) return [`Add your ${prov.label.split(" (")[0]} API key in Settings.${rp === "gemini" ? " Gemini has a free tier: get a key at aistudio.google.com/apikey." : ""}`, "Open Settings", openSettings];
  return null;
}
async function viaAccount(prompt) {
  let tier = "default";
  try { const lim = await P.sample.limits(); if (lim?.modelTiers?.includes("complex")) tier = "complex"; } catch {}
  const r = await P.sample(prompt, { signal: S.abort.signal, modelTier: tier, cache: false, onText: ({ text }) => setProg(null, `Writing the review… ${text.length.toLocaleString()} characters so far`) });
  return r.text;
}
async function viaApi(prompt) {
  const p = RP[S.settings.rProv];
  if (p.kind === "anthropic") {
    const headers = { "x-api-key": rKey(), "anthropic-version": "2023-06-01" };
    if (!useCurl()) headers["anthropic-dangerous-direct-browser-access"] = "true";
    const r = okOrThrow(await http({ url: "https://api.anthropic.com/v1/messages", headers, json: { model: rModel(), max_tokens: 8000, messages: [{ role: "user", content: prompt }] } }));
    return (parseJson(r, "Anthropic").content || []).map((b) => b.text || "").join("");
  }
  const headers = rKey() ? { Authorization: "Bearer " + rKey() } : {};
  const r = okOrThrow(await http({ url: rBase() + "/chat/completions", headers, json: { model: rModel(), messages: [{ role: "user", content: prompt }] } }));
  const c = parseJson(r, p.label).choices?.[0]?.message?.content;
  if (!c) throw new Error("The AI sent back an empty answer. Try again, or try another model.");
  return typeof c === "string" ? c : c.map((x) => x.text || "").join("");
}
async function runDraft() {
  if (S.busy) return;
  const block = draftBlocker();
  if (block) { toast(block[0], "error"); return; }
  const rp = S.settings.rProv, prov = RP[rp];
  S.busy = "draft"; S.cancel = { conv: null, cancelled: false }; S.abort = new AbortController();
  S.pipe.draft = "active"; setTab("R");
  const started = performance.now();
  const tick = setInterval(() => { if (rp !== "account") setProg(null, `Waiting for ${prov.label.split(" (")[0]}… ${Math.round((performance.now() - started) / 1000)}s`); }, 1000);
  setProg(null, "Reading your commentary…");
  try {
    let max = 240000;
    if (rp === "account") { try { max = Math.floor(((await P.sample.limits()).maxPromptBytes || max) * 0.9); } catch {} }
    const input = { title: S.title, mode: S.mode, style: S.settings.style, length: S.settings.length, notes: S.notes, who_for: S.rv.who_for, segments: S.segments, markers: S.markers, points: S.points.points };
    const { prompt, buckets, warn } = exegesisPrompt(input, max);
    if (warn) toast(warn, "error");
    const raw = rp === "account" ? await viaAccount(prompt) : await viaApi(prompt);
    const res = parseExegesis(raw, buckets, S.duration || Infinity);
    const { filled, kept } = applyDraft(S.rv, res.sections);
    if (res.chapters.length) S.chapters = res.chapters;
    if (res.clips.length) {
      S.clips = S.clips.filter((c) => !(c.ai && c.status === "suggested"));
      for (const c of res.clips) S.clips.push({ id: rid(), start: c.start, end: c.end, title: c.title, why: c.why, status: "suggested", ai: true, target: "orig" });
    }
    S.pipe.draft = "done";
    setProg(1, `Drafted ${filled.length} section(s).`);
    toast(`Drafted ${filled.length} section(s)${kept.length ? `; kept ${kept.length} you wrote yourself` : ""}. Read each one and press "I've reviewed this".`, "ok");
    changed("review", "clips", "markers");
  } catch (e) {
    if (isCancel(e)) { S.pipe.draft = "idle"; setProg(null, "Cancelled."); toast("Cancelled."); }
    else {
      if (e?.code === "not_granted") { S.sampleDenied = true; renderSettingsFields(); }
      if (e?.code === "rate_limited") e = new Error("You've hit your Claude usage limit for now. Try again later, or pick another review AI in Settings.");
      S.pipe.draft = "error"; setProg(null, "Failed: " + errText(e).split("\n")[0]);
      toast(errText(e), "error");
    }
  } finally { clearInterval(tick); S.busy = null; S.abort = null; renderPipeline(); renderReview(); schedulePersist(); }
}

/* ============================ rendering ============================ */
let _pending = new Set(), _rt = 0;
function changed(...parts) {
  parts.forEach((p) => _pending.add(p)); schedulePersist();
  if (!_rt) _rt = requestAnimationFrame(() => {
    _rt = 0; const p = _pending; _pending = new Set();
    if (p.has("segments")) { renderTranscript(); renderPipeline(); }
    if (p.has("clips")) { renderClips(); renderClipbar(); }
    if (p.has("markers") || p.has("review")) renderMarkers();
    if (p.has("review") || p.has("points")) renderReview();
    if (p.has("points")) { renderPoints(); renderTranscript(); }
    renderCounts(); requestDraw();
  });
}
function renderAll() {
  renderMode(); renderFileInfo(); renderClipbar(); renderPipeline(); renderTracks(); renderRoles(); renderPinTo();
  renderTranscript(); renderPoints(); renderReview(); renderClips(); renderMarkers(); renderCounts(); renderTabs(); renderHw(); updateTime(); requestDraw();
  renderLibBadge(); renderRecent();
}
function renderFileInfo() {
  $("fName").textContent = S.title && S.title !== S.base ? `${S.title} — ${S.name}` : S.name || S.title; $("fName").title = S.name;
  $("fMeta").textContent = [S.duration ? fmt(S.duration) : "", S.res, S.size ? (S.size / 1048576).toFixed(0) + " MB" : "", S.file ? "" : "not loaded"].filter(Boolean).join(" · ");
  $("tTot").textContent = fmt(S.duration);
}
function renderTracks() {
  const sel = $("audioTrack"); sel.textContent = "";
  if (!S.tracks.length) sel.append(el("option", { value: "", text: S.file ? "No audio tracks found" : "Load the recording to list tracks" }));
  for (const t of S.tracks) sel.append(el("option", { value: t.n, text: `Track ${t.n}${t.name ? " · " + t.name : ""} — ${ROLES[S.roles[t.n]] || ""}` }));
  sel.value = S.audioTrack;
  const q = $("qProv");
  if (!q.options.length) for (const [k, v] of Object.entries(TP)) if (tAvailable(k)) q.append(el("option", { value: k, text: `${v.short} — ${v.price}` }));
  q.value = S.settings.tProv;
}
function renderRoles() {
  const box = $("roleList"); box.textContent = "";
  $("tracksPanel").hidden = !S.tracks.length;
  for (const t of S.tracks) {
    const sel = el("select", { id: "role-" + t.n, "data-n": t.n, "aria-label": `Role for track ${t.n}` }, Object.entries(ROLES).map(([k, v]) => el("option", { value: k, text: v })));
    sel.value = S.roles[t.n] || "mixed";
    box.append(el("div", { class: "trk" }, el("span", { text: `Track ${t.n}${t.name ? " · " + t.name : ""} · ${t.codec || "?"} · ${t.ch || "?"}ch` }), sel));
  }
  const supported = video.audioTracks && video.audioTracks.length > 1 && S.tracks.length > 1;
  const roles = [...new Set(S.tracks.map((t) => S.roles[t.n]).filter((r) => r && r !== "ignore"))];
  $("listen").hidden = $("listenLbl").hidden = !(supported && roles.length > 1);
  for (const o of $("listen").options) o.hidden = o.disabled = !roles.includes(o.value);
  if (!$("listen").hidden && !roles.includes($("listen").value)) $("listen").value = roles[0];
}
$("roleList").addEventListener("change", (e) => {
  const n = +e.target.dataset.n; if (!n) return;
  S.roles[n] = e.target.value;
  if (!S.trackManual) S.audioTrack = transcribeTrack(S.tracks, S.roles);
  renderTracks(); renderRoles(); renderClips(); schedulePersist();
});
$("obsBtn").addEventListener("click", () => { const h = !$("obsPop").hidden; $("obsPop").hidden = h; $("obsBtn").setAttribute("aria-expanded", String(!h)); });
// Inside Claude, files beside the page can't be .zip, so link to the profile in the repo instead.
if (ARTIFACT) {
  const a = $("obsZip");
  a.removeAttribute("download");
  a.href = "https://github.com/OmegaRamyun/review-app/tree/main/obs-profile";
  a.target = "_blank"; a.rel = "noopener";
  a.textContent = "Get the ready-made OBS profile on GitHub";
}
$("listen").addEventListener("change", () => {
  const at = video.audioTracks; if (!at) return;
  for (let i = 0; i < at.length; i++) at[i].enabled = !!S.tracks[i] && S.roles[S.tracks[i].n] === $("listen").value;
});
function renderPipeline(light) {
  document.querySelectorAll("#steps li").forEach((li) => { li.className = S.pipe[li.dataset.s] === "idle" ? "" : S.pipe[li.dataset.s]; });
  $("barFill").style.width = (S.busy && S.prog != null ? Math.round(S.prog * 100) : S.pipe.transcribe === "done" ? 100 : 0) + "%";
  $("statusTxt").textContent = S.status;
  if (light) return;
  const tb = S.busy ? null : transcribeBlocker();
  $("goBtn").disabled = !!S.busy || !!tb; $("cancelBtn").hidden = !S.busy;
  why($("whyNot"), S.busy ? "" : tb?.[0], tb?.[1], tb?.[2]);
  const partial = S.tr && !S.tr.complete && Object.keys(S.tr.done || {}).length;
  $("goBtn").textContent = partial ? "Continue transcribing" : S.segments.length ? "Transcribe again" : "Transcribe";
  $("remuxBtn").disabled = !!S.busy;
  renderReviewButtons();
}
function renderHw() {
  const box = $("hwBox"), prov = TP[S.settings.tProv];
  if (ARTIFACT || prov.kind !== "browser") { box.hidden = true; return; }
  box.hidden = false; box.textContent = "";
  const D = S.duration, gpu = P.webgpu;
  const lines = [
    el("b", { text: "In-browser Whisper runs on your own PC. " }),
    "It needs a modern browser (Chrome or Edge) and ideally a decent graphics card. On a weak PC or a laptop it can take longer than the video itself. The first run downloads the model (",
    (BROWSER_MODELS.find((m) => m.id === S.settings.bModel) || BROWSER_MODELS[0]).mb + " MB), then it's cached.",
  ];
  box.append(...lines);
  const st = gpu == null ? "Checking your graphics card…" : gpu ? "Your browser can use your graphics card (WebGPU): good." : "No WebGPU here, so it will run on your CPU: slow. Chrome/Edge with an up-to-date GPU driver fixes that, or use Groq (cheap, fast).";
  box.append(el("div", { class: "small", style: "margin-top:4px", text: st }));
  if (D && gpu != null) {
    const [lo, hi] = browserEta(D, S.settings.bModel, gpu);
    const span = (a, b) => (b < 90 ? `${Math.max(5, Math.round(a))}–${Math.max(10, Math.round(b))} seconds` : `${Math.max(1, Math.round(a / 60))}–${Math.max(2, Math.round(b / 60))} minutes`);
    const len = D < 90 ? `${Math.round(D)}-second` : `${Math.round(D / 60)}-minute`;
    box.append(el("div", { class: "small", text: `Rough estimate for this ${len} video: ${span(lo, hi)}, plus the one-time download. You'll see the real speed after the first part.` }));
  }
}
function renderClipbar() {
  const bar = $("clipbar"); bar.textContent = "";
  S.settings.presets.forEach((n, i) => bar.append(el("button", { class: "btn", type: "button", "data-i": i, text: `Save last ${n}s`, "aria-keyshortcuts": String(i + 1) }, " ", el("kbd", { text: i + 1 }))));
  $("rangeTxt").textContent = `in ${S.inPt == null ? "–" : fmt(S.inPt)} / out ${S.outPt == null ? "–" : fmt(S.outPt)}`;
  document.querySelectorAll("#audioSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === S.settings.clipAudio)));
  $("modePill").textContent = S.settings.clipMode === "lossless" ? "Lossless clips" : "Frame-accurate clips";
  $("clipDest").textContent = hasFs() ? "Saves to " + projDir() + "/clips" : dirHandle && !ARTIFACT ? `Saves into ${dirHandle.name}/` : "Saves as downloads";
}
$("audioSeg").addEventListener("click", (e) => { const b = e.target.closest("button[data-m]"); if (!b) return; S.settings.clipAudio = b.dataset.m; saveSettings(); renderClipbar(); renderClips(); });
$("clipbar").addEventListener("click", (e) => { const b = e.target.closest("button[data-i]"); if (b) presetClip(S.settings.presets[+b.dataset.i]); });
function setTab(t) { S.tab = t; renderTabs(); }
function renderTabs() {
  for (const k of ["T", "P", "R", "C", "M"]) { $("tab" + k).setAttribute("aria-selected", String(S.tab === k)); $("p" + k).hidden = S.tab !== k; }
}
function renderCounts() {
  $("nT").textContent = S.segments.length || ""; $("nC").textContent = S.clips.length || ""; $("nM").textContent = S.markers.length + S.chapters.length || "";
  $("nP").textContent = S.points.points.length || "";
  const d = unreviewedDrafts(S.rv, sectionBuckets(S.mode, S.points.points, S.rv)).length;
  $("nR").textContent = d ? `${d} to check` : "";
}

/* ---- bucket pickers ---- */
function bucketOptions(sel, value, withAll) {
  sel.textContent = "";
  if (withAll) sel.append(el("option", { value: "", text: "All buckets" }));
  if (S.mode === "rapid") for (const b of RAPID_BUCKETS) sel.append(el("option", { value: b.id, text: b.label }));
  else for (const g of BUCKET_GROUPS) sel.append(el("optgroup", { label: g.label }, g.ids.map((id) => el("option", { value: id, text: bucketLabel(id) }))));
  // Keep a point's bucket from the other mode selectable.
  if (value && ![...sel.options].some((o) => o.value === value)) sel.append(el("option", { value, text: bucketLabel(value) }));
  sel.value = value ?? "";
}
function pinBucket() {
  const ids = bucketsFor(S.mode).map((b) => b.id);
  return ids.includes(S.settings.pinBucket) ? S.settings.pinBucket : S.mode === "rapid" ? "rapid-feel" : "character";
}
function renderPinTo() { bucketOptions($("pinTo"), pinBucket()); bucketOptions($("ptFilter"), S.ptFilter, true); }
$("pinTo").addEventListener("change", (e) => { S.settings.pinBucket = e.target.value; saveSettings(); });
$("ptFilter").addEventListener("change", (e) => { S.ptFilter = e.target.value; renderPoints(); });

/* ---- transcript ---- */
let segEls = [], curSeg = -1, lastScroll = 0;
function renderTranscript() {
  const list = $("segList"); list.textContent = ""; segEls = []; curSeg = -1;
  if (!S.segments.length) { list.append(el("div", { class: "emptynote", text: "No transcript yet. Press Transcribe, or import an .srt / .vtt / .txt file." })); return; }
  const q = $("trSearch").value.trim().toLowerCase(), frag = document.createDocumentFragment();
  const pinned = new Set(S.points.points.map((p) => p.time));
  S.segments.forEach((g, i) => {
    if (q && !g.t.toLowerCase().includes(q)) return;
    const row = el("div", { class: "seg", "data-i": i },
      el("button", { class: "tc", type: "button", "data-act": "seek", text: fmt(g.s), title: "Jump to this moment" }),
      el("span", { class: "tx", text: g.t, title: "Double-click to edit" }),
      el("span", { class: "acts" },
        pinned.has(g.s) ? el("span", { class: "dot", title: "Pinned as a point" }) : null,
        el("button", { class: "btn sm", type: "button", "data-act": "pin", text: "Pin" }),
        el("button", { class: "btn sm", type: "button", "data-act": "clip", text: "Clip" }),
        el("button", { class: "btn sm", type: "button", "data-act": "mark", text: "Marker" })));
    segEls[i] = row; frag.append(row);
  });
  list.append(frag); updateCurSeg(video.currentTime || 0, true);
}
function updateCurSeg(t, force) {
  const segs = S.segments; if (!segs.length) return;
  let lo = 0, hi = segs.length - 1, idx = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid].s <= t + 0.05) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
  if (idx >= 0 && t > segs[idx].e + 3) idx = -1;
  if (idx === curSeg && !force) return;
  segEls[curSeg]?.classList.remove("cur"); curSeg = idx;
  const row = segEls[idx]; if (!row) return;
  row.classList.add("cur");
  const list = $("segList");
  if (S.tab === "T" && !video.paused && Date.now() - lastScroll > 3000) list.scrollTop = row.offsetTop - list.offsetTop - list.clientHeight / 3;
}
["wheel", "touchmove", "pointerdown", "keydown"].forEach((ev) => $("segList").addEventListener(ev, () => (lastScroll = Date.now()), { passive: true }));
$("segList").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const i = +b.closest(".seg").dataset.i, g = S.segments[i];
  if (b.dataset.act === "seek") seek(g.s);
  else if (b.dataset.act === "pin") pinPoint(g.s, g.t);
  else if (b.dataset.act === "clip") {
    if (!needFile("cut clips")) return;
    const st = Math.max(0, g.s - 2), c = addClip(st, Math.min(S.duration || Infinity, st + S.settings.presets[1]));
    if (c) exportClip(c);
  } else if (b.dataset.act === "mark") { addMarker(g.s, g.t.slice(0, 80)); toast("Marker added at " + fmt(g.s)); }
});
$("segList").addEventListener("dblclick", (e) => {
  const tx = e.target.closest(".tx"); if (!tx) return;
  tx.contentEditable = "true"; tx.focus();
  const r = document.createRange(); r.selectNodeContents(tx); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
});
$("segList").addEventListener("keydown", (e) => {
  const tx = e.target.closest?.(".tx[contenteditable=true]"); if (!tx) return;
  if (e.key === "Enter") { e.preventDefault(); tx.blur(); }
  if (e.key === "Escape") { tx.textContent = S.segments[+tx.closest(".seg").dataset.i].t; tx.blur(); }
});
$("segList").addEventListener("focusout", (e) => {
  const tx = e.target.closest?.(".tx[contenteditable=true]"); if (!tx) return;
  tx.contentEditable = "false";
  const g = S.segments[+tx.closest(".seg").dataset.i], v = tx.textContent.replace(/\s+/g, " ").trim();
  if (v && v !== g.t) { g.t = v; changed(); } else tx.textContent = g.t;
});
$("trSearch").addEventListener("input", renderTranscript);
const pickSubs = () => $("trFile").click();
$("trImport").addEventListener("click", pickSubs);
$("trImport2").addEventListener("click", pickSubs);
$("trFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const segs = parseTranscriptFile(await f.text(), f.name, S.duration);
    if (!segs.length) throw new Error("no text found in that file");
    S.segments = segs; S.tr = null; S.pipe.transcribe = "done"; S.status = `Imported ${segs.length} lines.`;
    changed("segments"); setTab("T"); toast(`Imported ${segs.length} lines.`, "ok");
  } catch (err) { toast("Import failed: " + errText(err) + ". Use an .srt, .vtt or plain .txt file.", "error"); }
});
$("trSrt").addEventListener("click", () => (S.segments.length ? saveOut("transcript.srt", toSRT(S.segments), "application/x-subrip") : toast("No transcript to export yet.", "error")));
$("trCopy").addEventListener("click", () => (S.segments.length ? copyText(S.segments.map((g) => `[${fmt(g.s)}] ${g.t}`).join("\n")) : toast("No transcript to copy yet.", "error")));

/* ---- points ---- */
const shotUrls = new Map();
async function shotUrl(name) {
  const key = `${S.sid}/${name}`;
  if (shotUrls.has(key)) return shotUrls.get(key);
  const blob = await idb.get("shots", key);
  if (!blob) return null;
  const u = URL.createObjectURL(blob); shotUrls.set(key, u); return u;
}
function pinPoint(time, quote) {
  const bucket = pinBucket();
  const p = newPoint(S.points, { bucket, quote: quote || "", time, text: "", screenshot: null, shot_time: null });
  changed("points");
  toast(`Pinned to ${bucketLabel(bucket)} at ${fmt(time)}.`, "ok", { label: "Write a note", fn: () => { setTab("P"); setTimeout(() => $("pt-" + p.id)?.focus(), 50); } });
  return p;
}
function renderPoints() {
  const list = $("ptList"); list.textContent = "";
  const pts = filterPoints(S.points.points, S.ptFilter);
  if (!pts.length) {
    list.append(el("div", { class: "emptynote", text: S.points.points.length ? "No points in this bucket." : "No points yet. Press P (or \"Pin point\") while watching, or \"Pin\" on a transcript line. Points steer the AI and become field notes on your review page." }));
    return;
  }
  for (const p of pts) {
    const sel = el("select", { "data-b": p.id, "aria-label": "Bucket", style: "width:auto;flex:1 1 140px" }); bucketOptions(sel, p.bucket);
    const img = el("img", { class: "shot", alt: `Screenshot at ${fmt(p.shot_time ?? p.time)}`, hidden: !p.screenshot });
    if (p.screenshot) shotUrl(p.screenshot).then((u) => { if (u) img.src = u; else img.hidden = true; });
    list.append(el("div", { class: "item pt", "data-id": p.id },
      el("div", { class: "hd" },
        el("button", { class: "btn sm mono", type: "button", "data-a": "seek", text: fmt(p.time), title: "Jump there" }), sel,
        el("button", { class: "btn sm danger", type: "button", "data-a": "del", text: "Delete" })),
      p.quote ? el("q", { text: p.quote }) : null,
      el("textarea", { id: "pt-" + p.id, "data-t": p.id, rows: 2, placeholder: "Your note — what you think about this moment", "aria-label": "Point note" }, p.text),
      el("div", { class: "row" }, img,
        el("button", { class: "btn sm", type: "button", "data-a": "shot", text: p.screenshot ? "Replace screenshot" : "Grab screenshot" }),
        p.screenshot ? el("button", { class: "btn sm", type: "button", "data-a": "unshot", text: "Remove screenshot" }) : null)));
  }
}
$("ptList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const id = b.closest(".item").dataset.id, p = S.points.points.find((x) => x.id === id); if (!p) return;
  const a = b.dataset.a;
  if (a === "seek") seek(p.time);
  else if (a === "del") confirmClick(b, "Really delete?", async () => { deletePoint(S.points, id); if (p.screenshot) await idb.del("shots", `${S.sid}/${p.screenshot}`); changed("points"); });
  else if (a === "shot") {
    if (!needFile("grab screenshots")) return;
    try {
      if (Math.abs(video.currentTime - p.time) > 0.5) { seek(p.time); await new Promise((r) => video.addEventListener("seeked", r, { once: true })); }
      const { blob, time } = await grabFrame(video, S.file);
      const name = shotName(p.id);
      if (!(await idb.put("shots", `${S.sid}/${name}`, blob))) throw new Error("the browser wouldn't store it");
      if (p.screenshot) await idb.del("shots", `${S.sid}/${p.screenshot}`);
      updatePoint(S.points, id, { screenshot: name, shot_time: time });
      changed("points"); toast("Screenshot saved to the point.", "ok");
    } catch (err) { toast("Couldn't grab a screenshot: " + errText(err), "error"); }
  } else if (a === "unshot") { await idb.del("shots", `${S.sid}/${p.screenshot}`); updatePoint(S.points, id, { screenshot: null, shot_time: null }); changed("points"); }
});
$("ptList").addEventListener("input", (e) => { const id = e.target.dataset.t; if (id) { updatePoint(S.points, id, { text: e.target.value }); schedulePersist(); renderCounts(); } });
$("ptList").addEventListener("change", (e) => { const id = e.target.dataset.b; if (id) { updatePoint(S.points, id, { bucket: e.target.value }); changed("points"); } });
$("ptAdd").addEventListener("click", () => { if (needFile("pin points at the playhead")) { const p = pinPoint(video.currentTime, curQuote()); setTab("P"); setTimeout(() => $("pt-" + p.id)?.focus(), 50); } });
$("pinBtn").addEventListener("click", () => { if (needFile("pin points")) pinPoint(video.currentTime, curQuote()); });
const curQuote = () => (curSeg >= 0 && S.segments[curSeg] ? S.segments[curSeg].t : "");

/* ---- review ---- */
const reviewBuckets = () => sectionBuckets(S.mode, S.points.points, S.rv);
function exportBlocker() {
  const b = reviewBuckets();
  if (!b.length && !S.rv.verdict.trim()) return "Nothing to export yet. Pin points or press \"Begin the exegesis\" first.";
  const d = unreviewedDrafts(S.rv, b);
  if (d.length) return `${d.length} section(s) still hold unchecked AI text: ${d.map((x) => bucketLabel(x).replace(/ \(rapid\)$/, "")).join(", ")}. Read each one, fix anything wrong, then press "I've reviewed this" (or "Mark all as reviewed").`;
  return null;
}
function renderReviewButtons() {
  const db = S.busy ? null : draftBlocker();
  $("draftBtn").disabled = !!S.busy || !!db;
  $("draftBtn").textContent = Object.keys(S.rv.sections).length ? "Redraft unchecked sections" : "Begin the exegesis";
  why($("draftWhy"), S.busy === "draft" ? "" : db?.[0], db?.[1], db?.[2]);
  const xb = exportBlocker();
  for (const id of ["dlHtml", "dlMd", "dlZip", "cpItch", "cpMd"]) $(id).disabled = !!xb;
  why($("exportWhy"), xb);
  const rp = RP[S.settings.rProv];
  $("draftInfo").textContent = `AI: ${rp.label.split(" (")[0]} · ${$("sStyle").selectedOptions[0]?.textContent || S.settings.style} · ${S.settings.length}`;
}
function renderReview() {
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  set("gameTitle", S.title); set("event", S.event); set("whoFor", S.rv.who_for); set("score", S.rv.score); set("verdict", S.rv.verdict); set("notes", S.notes);
  document.querySelectorAll("#modeSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  $("scoreField").hidden = S.mode === "rapid";
  const list = $("secList"), active = document.activeElement?.dataset?.sec;
  const buckets = reviewBuckets();
  if (active && buckets.includes(active)) { renderReviewButtons(); renderDraftBanner(buckets); return; } // don't rebuild under the cursor
  list.textContent = "";
  if (!buckets.length) {
    const plan = exegesisBuckets(S.mode, S.points.points).map((b) => bucketLabel(b).replace(/ \(rapid\)$/, "")).join(", ");
    list.append(el("div", { class: "emptynote", text: `Press "Begin the exegesis" and the AI drafts these sections from your commentary: ${plan}. You check and edit every one before anything is exported.` }));
  }
  for (const b of buckets) {
    const s = S.rv.sections[b], draft = !!(s?.draft && s.prose.trim()), n = S.points.points.filter((p) => p.bucket === b).length;
    list.append(el("div", { class: "item sec-item" + (draft ? " draft" : ""), "data-b": b },
      el("div", { class: "hd" },
        el("b", { text: bucketLabel(b).replace(/ \(rapid\)$/, "") }),
        n ? el("span", { class: "muted small", text: `${n} point${n === 1 ? "" : "s"}` }) : null,
        s?.prose.trim() ? el("span", { class: "pill " + (draft ? "draft" : "ok"), text: draft ? "AI draft — not checked" : "Checked" }) : el("span", { class: "pill", text: "Empty" }),
        el("div", { class: "grow" }),
        draft ? el("button", { class: "btn sm primary", type: "button", "data-a": "sign", text: "I've reviewed this ✓" }) : null),
      el("textarea", { "data-sec": b, id: "sec-" + b, rows: 4, "aria-label": bucketLabel(b) + " section", placeholder: "Write this section, or let the AI draft it." }, s?.prose || "")));
  }
  renderDraftBanner(buckets);
  renderReviewButtons();
  renderCounts();
}
function renderDraftBanner(buckets) {
  const d = unreviewedDrafts(S.rv, buckets);
  $("draftBanner").hidden = !d.length;
  $("draftBannerTxt").textContent = `${d.length} section${d.length === 1 ? " is" : "s are"} AI text you haven't checked yet. The AI only knows what you said, but it can still get things wrong.`;
}
$("secList").addEventListener("input", (e) => {
  const b = e.target.dataset.sec; if (!b) return;
  const cur = S.rv.sections[b];
  S.rv.sections[b] = { prose: e.target.value, draft: cur ? cur.draft : false };
  if (!e.target.value.trim()) delete S.rv.sections[b];
  schedulePersist(); renderReviewButtons(); renderCounts();
});
$("secList").addEventListener("focusout", () => setTimeout(() => { if (!document.activeElement?.dataset?.sec) renderReview(); }, 0));
$("secList").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-a=sign]"); if (!btn) return;
  const b = btn.closest(".item").dataset.b;
  if (S.rv.sections[b]) S.rv.sections[b].draft = false;
  changed("review");
});
$("signAll").addEventListener("click", (e) => confirmClick(e.currentTarget, "Sure? You read them all?", () => {
  for (const b of reviewBuckets()) if (S.rv.sections[b]) S.rv.sections[b].draft = false;
  changed("review");
}));
$("modeSeg").addEventListener("click", (e) => { const b = e.target.closest("button[data-mode]"); if (!b) return; S.mode = b.dataset.mode; renderPinTo(); changed("review", "points"); });
for (const [id, fn] of [["gameTitle", (v) => (S.title = v)], ["event", (v) => (S.event = v)], ["whoFor", (v) => (S.rv.who_for = v)], ["score", (v) => (S.rv.score = v)], ["verdict", (v) => (S.rv.verdict = v)], ["notes", (v) => (S.notes = v)]])
  $(id).addEventListener("input", (e) => { fn(e.target.value); schedulePersist(); renderReviewButtons(); if (id === "gameTitle") renderFileInfo(); });
$("draftBtn").addEventListener("click", runDraft);

/* ---- export ---- */
async function ensureSlug() {
  const all = await allSessions();
  const entries = all.filter((r) => r.review?.slug && r.id !== S.sid).map((r) => ({ slug: r.review.slug, session_id: r.id, title: r.title, date: r.date, mode: r.mode }));
  S.rv.slug = chooseSlug(S.rv.slug, S.title, S.sid, entries);
  return S.rv.slug;
}
function pageFor(rec, shotUrlFn) {
  return renderPage({ title: rec.title, mode: rec.mode === "rapid" ? "rapid" : "full", review: parseReview(JSON.stringify(rec.review)), points: (rec.points || emptyPoints()).points, shotUrl: shotUrlFn, date: rec.date || new Date().toISOString() });
}
async function shotsDataUrls(rec) {
  const map = new Map();
  for (const p of rec.points?.points || []) if (p.screenshot) { const b = await idb.get("shots", `${rec.id}/${p.screenshot}`); if (b) map.set(p.screenshot, await blobToDataUrl(b)); }
  return map;
}
/** A session's review as Markdown (sections in page order, field notes under each). */
function mdFor(rec, shotPath) {
  const mode = rec.mode === "rapid" ? "rapid" : "full";
  const review = parseReview(JSON.stringify(rec.review)), pts = (rec.points || emptyPoints()).points;
  const secs = sectionBuckets(mode, pts, review).map((b) => ({
    label: bucketLabel(b).replace(/ \(rapid\)$/, ""),
    prose: review.sections[b]?.prose || "",
    notes: pts.filter((p) => p.bucket === b).sort((x, y) => x.time - y.time).map((p) => ({ time: p.time, text: p.text, quote: p.quote, shot: p.screenshot })),
  }));
  const kicker = `${mode === "rapid" ? "Demo-day quick take" : "Full review"}${rec.event ? ` · ${rec.event}` : ""} · ${String(rec.date || "").slice(0, 10)}`;
  return reviewMarkdown(rec.title, review.verdict, review.who_for, mode === "full" ? review.score : "", secs, { kicker, shotPath });
}
async function markExported() {
  await ensureSlug();
  if (S.rv.publish_state === "draft") S.rv.publish_state = "exported";
  await persistNow();
  renderLibrary();
}
$("pvBtn").addEventListener("click", async () => {
  const shots = await shotsDataUrls(record());
  $("pvFrame").srcdoc = pageFor(record(), (n) => shots.get(n) || null);
  $("preview").hidden = false; $("pvClose").focus();
});
$("pvClose").addEventListener("click", () => ($("preview").hidden = true));
$("dlHtml").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  const shots = await shotsDataUrls(record());
  await saveOut(`${S.rv.slug}.html`, pageFor(record(), (n) => shots.get(n) || null), "text/html");
});
$("dlZip").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  const all = await allSessions();
  const recs = all.filter((r) => r.id === S.sid || (r.review?.publish_state && r.review.publish_state !== "draft" && r.review.slug));
  const files = []; let entries = [];
  for (const r of recs) {
    const rec = r.id === S.sid ? record() : r;
    const sl = rec.review.slug;
    files.push({ name: `${sl}/index.html`, data: pageFor(rec, (n) => `shots/${n}`) });
    files.push({ name: `${sl}/review.md`, data: mdFor(rec, (n) => `shots/${n}`) });
    for (const p of rec.points?.points || []) if (p.screenshot) {
      const b = await idb.get("shots", `${rec.id}/${p.screenshot}`);
      if (b) files.push({ name: `${sl}/shots/${p.screenshot}`, data: new Uint8Array(await b.arrayBuffer()) });
    }
    entries = upsertEntry(entries, { slug: sl, session_id: rec.id, title: rec.title || "Untitled", date: rec.date || "", mode: rec.mode === "rapid" ? "rapid" : "full" });
  }
  files.unshift({ name: "index.html", data: renderIndex(entries) });
  await saveOut("review-site.zip", new Blob([zip(files)], { type: "application/zip" }), "application/zip");
  toast(`The zip has ${entries.length} review${entries.length === 1 ? "" : "s"}. Each review folder has the HTML page and a review.md. Upload the folder to any static host, or take the .md anywhere.`);
});
$("cpItch").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  const site = normalizeSiteBase(S.settings.site);
  const text = itchComment({ hook: hookLine(S.rv, S.points.points, S.mode), verdict: S.rv.verdict, url: site ? reviewUrl(site, S.rv.slug) : "" });
  S.rv.itch_comment = text; schedulePersist();
  copyText(text);
});
$("cpMd").addEventListener("click", () => {
  if (exportBlocker()) return;
  copyText(mdFor(record(), null));
});
$("dlMd").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  await saveOut(`${S.rv.slug}.md`, mdFor(record(), null), "text/markdown");
  if (S.points.points.some((p) => p.screenshot)) toast("Screenshots aren't inside a single .md file. \"Download review site (.zip)\" includes review.md with its screenshots.");
});

/* ---- clips tab ---- */
function renderClipProgress(c) {
  const pill = document.querySelector(`#clipList .item[data-id="${c.id}"] .pill`);
  if (pill && c.status === "saving") pill.textContent = `saving ${Math.round((c.progress || 0) * 100)}%`;
}
function renderClips() {
  const list = $("clipList"); list.textContent = "";
  if (!S.clips.length) { list.append(el("div", { class: "emptynote", text: "No clips yet. Use the \"Save last Ns\" buttons, set in/out points, or draft the review to get suggestions." })); return; }
  [...S.clips].sort((a, b) => a.start - b.start).forEach((c) => {
    const item = el("div", { class: "item", "data-id": c.id },
      el("div", { class: "hd" },
        el("b", { text: c.title || `Clip at ${fmt(c.start)}` }),
        el("span", { class: "mono muted", text: `${fmt(c.start)}–${fmt(c.end)} · ${Math.round(c.end - c.start)}s` }),
        el("span", { class: "pill " + c.status, text: c.status === "ready" ? "not exported" : c.status })));
    if (c.why) item.append(el("div", { class: "muted", text: c.why }));
    if (c.status === "saved" && c.file) item.append(el("div", { class: "muted small", text: c.file }));
    if (c.status === "error" && c.error) item.append(el("div", { class: "small", style: "color:var(--danger)", text: c.error }));
    item.append(el("div", { class: "ac" },
      el("select", { class: "btn sm", "data-target": c.id, "aria-label": "Export as", id: "ct-" + c.id, style: "width:auto" },
        Object.entries(TARGETS).map(([v, t]) => el("option", { value: v, text: t, selected: (c.target || "orig") === v }))),
      el("select", { class: "btn sm", "data-audio": c.id, "aria-label": "Audio for this clip", id: "ca-" + c.id, style: "width:auto", disabled: c.target === "chan" },
        [["", "Audio: default"], ["clean", "Clean"], ["commentary", "With commentary"], ["all", "All tracks"]].map(([v, t]) => el("option", { value: v, text: t, selected: (c.audio || "") === v }))),
      el("button", { class: "btn sm", type: "button", "data-a": "prev", text: "Preview" }),
      el("button", { class: "btn sm primary", type: "button", "data-a": "save", disabled: c.status === "saving", text: c.status === "saved" ? "Export again" : "Export" }),
      el("button", { class: "btn sm danger", type: "button", "data-a": "rm", text: "Remove" })));
    list.append(item);
  });
}
$("clipList").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const c = S.clips.find((x) => x.id === b.closest(".item").dataset.id); if (!c) return;
  if (b.dataset.a === "prev") { if (!needFile("preview clips")) return; seek(c.start); video.play().catch(() => {}); S.previewEnd = c.end; }
  else if (b.dataset.a === "save") exportClip(c);
  else if (b.dataset.a === "rm") confirmClick(b, "Remove?", () => { S.clips = S.clips.filter((x) => x !== c); changed("clips"); });
});
$("clipList").addEventListener("change", (e) => {
  const ida = e.target.dataset.audio, idt = e.target.dataset.target;
  const c = S.clips.find((x) => x.id === (ida || idt)); if (!c) return;
  if (ida) c.audio = e.target.value || undefined;
  if (idt) { c.target = e.target.value; renderClips(); }
  schedulePersist();
});
$("saveAll").addEventListener("click", () => { const sug = S.clips.filter((c) => c.status === "suggested"); if (!sug.length) return toast("No suggested clips. Draft the review to get some."); sug.forEach(exportClip); });

/* ---- markers / chapters ---- */
function addMarker(t, note) { S.markers.push({ id: rid(), t, note: note || "" }); S.markers.sort((a, b) => a.t - b.t); changed("markers"); }
function ytChapters() {
  const ch = S.chapters.length ? S.chapters.map((c) => ({ t: c.t, title: c.title })) : S.markers.map((m) => ({ t: m.t, title: m.note || "Marker" }));
  if (!ch.length) return "";
  if (ch[0].t > 0) ch.unshift({ t: 0, title: "Intro" }); else ch[0].t = 0;
  return ch.map((c) => `${fmt(c.t)} ${c.title}`).join("\n");
}
function chaptersFile() {
  let t = ytChapters();
  if (S.markers.length) t += (t ? "\n\n" : "") + "Markers:\n" + S.markers.map((m) => `${fmt(m.t)} ${m.note}`).join("\n");
  return t + "\n";
}
function renderMarkers() {
  const list = $("mkList"); list.textContent = "";
  if (!S.markers.length && !S.chapters.length) { list.append(el("div", { class: "emptynote", text: "No markers yet. Press M while watching, or \"Marker\" next to a transcript line. The AI also suggests chapters." })); return; }
  if (S.chapters.length) {
    list.append(el("h4", { class: "sec", text: "Chapters (AI)" }));
    for (const c of S.chapters) list.append(el("div", { class: "item" }, el("div", { class: "hd" }, el("button", { class: "btn sm mono", type: "button", "data-seek": c.t, text: fmt(c.t) }), el("span", { text: c.title }))));
  }
  if (S.markers.length) {
    list.append(el("h4", { class: "sec", text: "Markers" }));
    for (const m of S.markers) list.append(el("div", { class: "item", "data-id": m.id }, el("div", { class: "hd" },
      el("button", { class: "btn sm mono", type: "button", "data-seek": m.t, text: fmt(m.t) }),
      el("input", { type: "text", value: m.note, "aria-label": "Marker note at " + fmt(m.t), id: "mk-" + m.id, style: "flex:1 1 140px" }),
      el("button", { class: "btn sm danger", type: "button", "data-del": m.id, text: "Delete" }))));
  }
}
$("mkList").addEventListener("click", (e) => {
  const s = e.target.closest("[data-seek]"); if (s) return seek(+s.dataset.seek);
  const d = e.target.closest("[data-del]"); if (d) confirmClick(d, "Delete?", () => { S.markers = S.markers.filter((m) => m.id !== d.dataset.del); changed("markers"); });
});
$("mkList").addEventListener("input", (e) => { const it = e.target.closest(".item[data-id]"); const m = it && S.markers.find((x) => x.id === it.dataset.id); if (m) { m.note = e.target.value; schedulePersist(); } });
$("ytCopy").addEventListener("click", () => { const t = ytChapters(); t ? copyText(t) : toast("No chapters or markers yet.", "error"); });
$("mkSave").addEventListener("click", () => (S.markers.length || S.chapters.length ? saveOut("chapters.txt", chaptersFile(), "text/plain") : toast("Nothing to save yet.", "error")));
function openMarker() {
  if (!needFile("add markers at the playhead")) return;
  S.markerAt = video.currentTime; $("markerAt").textContent = fmt(S.markerAt);
  $("markerBar").hidden = false; $("markerNote").value = ""; $("markerNote").focus();
}
function closeMarker(save) {
  if (save && S.markerAt != null) { addMarker(S.markerAt, $("markerNote").value.trim()); toast("Marker added at " + fmt(S.markerAt)); }
  S.markerAt = null; $("markerBar").hidden = true;
}
$("markerNote").addEventListener("keydown", (e) => { if (e.key === "Enter") closeMarker(true); else if (e.key === "Escape") closeMarker(false); });
$("markerSave").addEventListener("click", () => closeMarker(true));
$("markerCancel").addEventListener("click", () => closeMarker(false));
$("markBtn").addEventListener("click", openMarker);

/* ============================ library ============================ */
const STATUS_CLS = { imported: "", transcribed: "s-transcribed", "points pinned": "s-points", drafted: "s-drafted", "review done": "s-done", published: "s-published" };
function renderLibBadge() {
  $("nLib").textContent = sessionsCache.length || "";
  const rows = libraryRows(), st = new Map(rows.map((r) => [r.session.id, r.status]));
  const next = queue.length ? nextInQueue(queue, (id) => st.get(id), S.sid) : null;
  $("nextBtn").hidden = !next;
  $("nextBtn").dataset.id = next || "";
}
function libRow(r, inQueue) {
  const s = r.session, cur = s.id === S.sid;
  return el("div", { class: "libRow" + (cur ? " cur" : ""), "data-id": s.id },
    el("div", { class: "t" }, el("b", { text: s.title || s.recording_path || "Untitled" }),
      el("small", { text: [s.event, fmtDate(s.date), s.recording_path, r.points ? `${r.points} points` : ""].filter(Boolean).join(" · ") })),
    el("span", { class: "status " + (STATUS_CLS[r.status] || ""), text: r.status }),
    el("button", { class: "btn sm" + (cur ? "" : " primary"), type: "button", "data-a": "open", disabled: cur, text: cur ? "Open now" : "Open" }),
    inQueue ? [el("button", { class: "btn sm", type: "button", "data-a": "up", text: "↑", "aria-label": "Move up" }), el("button", { class: "btn sm", type: "button", "data-a": "down", text: "↓", "aria-label": "Move down" }), el("button", { class: "btn sm", type: "button", "data-a": "unq", text: "Unqueue" })]
      : el("button", { class: "btn sm", type: "button", "data-a": queue.includes(s.id) ? "unq" : "q", text: queue.includes(s.id) ? "Unqueue" : "Queue" }),
    inQueue ? null : el("button", { class: "btn sm danger", type: "button", "data-a": "del", text: "Delete" }));
}
async function renderLibrary() {
  await allSessions();
  const rows = libraryRows(), byId = new Map(rows.map((r) => [r.session.id, r]));
  queue = queue.filter((id) => byId.has(id));
  const ql = $("queueList"); ql.textContent = "";
  if (!queue.length) ql.append(el("div", { class: "muted small", text: "Empty. Queue sessions below, or use \"Add recordings…\" to queue a batch. \"Work next →\" then jumps to the next unfinished one." }));
  for (const id of queue) ql.append(libRow(byId.get(id), true));
  const list = $("libList"); list.textContent = "";
  const found = searchRows(rows, $("libSearch").value);
  if (!found.length) list.append(el("div", { class: "muted small", text: rows.length ? "No match." : "No sessions yet. Load a video to start one." }));
  for (const r of found) list.append(libRow(r, false));
  renderLibBadge(); renderRecent();
}
function renderRecent() {
  const box = $("recent"), list = $("recentList");
  const rows = libraryRows().slice(0, 5);
  box.hidden = !rows.length || !$("main").hidden;
  list.textContent = "";
  for (const r of rows) list.append(libRow(r, false));
}
async function libAction(e) {
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const id = b.closest(".libRow").dataset.id, a = b.dataset.a;
  if (a === "open") { $("library").hidden = true; await openSession(id); }
  else if (a === "q") { queue = enqueue(queue, [id]); await saveQueue(); renderLibrary(); }
  else if (a === "unq") { queue = queue.filter((x) => x !== id); await saveQueue(); renderLibrary(); }
  else if (a === "up" || a === "down") {
    const i = queue.indexOf(id), j = a === "up" ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < queue.length) { [queue[i], queue[j]] = [queue[j], queue[i]]; await saveQueue(); renderLibrary(); }
  } else if (a === "del") confirmClick(b, "Delete forever?", async () => {
    await idb.del("sessions", id); await idb.delPrefix("shots", id + "/");
    queue = queue.filter((x) => x !== id); await saveQueue(); fileCache.delete(id);
    if (id === S.sid) { Object.assign(S, fresh()); S.loaded = false; $("main").hidden = true; $("empty").hidden = false; video.removeAttribute("src"); setNotice(""); }
    toast("Session deleted."); renderLibrary();
  });
}
$("libList").addEventListener("click", libAction);
$("queueList").addEventListener("click", libAction);
$("recentList").addEventListener("click", libAction);
$("libSearch").addEventListener("input", renderLibrary);
$("libBtn").addEventListener("click", async () => { $("library").hidden = false; await renderLibrary(); $("libClose").focus(); });
$("recentAll").addEventListener("click", () => $("libBtn").click());
$("libClose").addEventListener("click", () => ($("library").hidden = true));
$("libAdd").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
$("nextBtn").addEventListener("click", () => { const id = $("nextBtn").dataset.id; if (id) openSession(id); });
$("libExport").addEventListener("click", async () => {
  if (!S.sid) return toast("Open a session first.", "error");
  await persistNow();
  const shots = {};
  for (const p of S.points.points) if (p.screenshot) { const b = await idb.get("shots", `${S.sid}/${p.screenshot}`); if (b) shots[p.screenshot] = await blobToDataUrl(b); }
  const data = JSON.stringify({ format: "aggy-exegesis-project", version: 1, session: record(), shots });
  await saveOut(`${safeName(S.title || S.base)}.aggy.json`, data, "application/json");
});
$("libImport").addEventListener("click", () => $("projFile").click());
$("projFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d?.format !== "aggy-exegesis-project" || !d.session?.id) throw new Error("that isn't an Aggy Exegesis project file");
    const all = await allSessions();
    let id = d.session.id;
    if (all.some((r) => r.id === id)) id = newSessionId(d.session.fileName || "import", new Date(), new Set(all.map((r) => r.id)));
    await idb.put("sessions", id, { ...d.session, id });
    for (const [name, url] of Object.entries(d.shots || {})) { const b = await (await fetch(url)).blob(); await idb.put("shots", `${id}/${name}`, b); }
    toast("Project imported.", "ok");
    $("library").hidden = true;
    await openSession(id);
  } catch (err) { toast("Import failed: " + errText(err), "error"); }
});

/* ============================ settings ============================ */
function openSettings() { renderSettingsFields(); $("settings").hidden = false; $("setClose").focus(); }
function closeSettings() { $("settings").hidden = true; renderAll(); }
function renderSettingsFields() {
  const s = S.settings, tp = TP[s.tProv], rp = RP[s.rProv];
  $("setNote").textContent = ARTIFACT
    ? "API keys are stored only on this computer (in ~/.aggy-exegesis/settings.json with the desktop app, otherwise in this browser) and are only sent to the provider you pick."
    : "API keys are stored only in this browser and are only ever sent to the provider you pick. Anyone using this browser profile can see them, so don't use a shared computer.";
  const tsel = $("sTProv");
  if (!tsel.options.length) for (const [k, v] of Object.entries(TP)) if (tAvailable(k)) tsel.append(el("option", { value: k, text: `${v.label} — ${v.price}` }));
  const rsel = $("sRProv");
  if (!rsel.options.length) for (const [k, v] of Object.entries(RP)) if (ARTIFACT || k !== "account") rsel.append(el("option", { value: k, text: v.label }));
  for (const o of rsel.options) if (o.value === "account") o.disabled = !P.sample || S.sampleDenied;
  tsel.value = s.tProv; rsel.value = s.rProv;
  const tCors = !ARTIFACT && tp.cors === "maybe" ? " · may not work from a browser (untested)" : "";
  $("tPrice").textContent = tp.price + (tp.kind === "browser" ? "" : " · rough list price") + tCors + (ARTIFACT && !hasFs() && tp.kind !== "browser" ? " · needs the Claude desktop app" : "");
  $("browserBox").hidden = tp.kind !== "browser";
  const bs = $("sBModel");
  if (!bs.options.length) for (const m of BROWSER_MODELS) bs.append(el("option", { value: m.id, text: m.label }));
  bs.value = s.bModel;
  $("hwNote").textContent = "Runs on your own PC: no key, nothing uploaded. Needs Chrome or Edge, ideally with a decent graphics card. On weak PCs or laptops it can take longer than the video itself. The first run downloads the model. " +
    (P.webgpu == null ? "" : P.webgpu ? "Your browser has WebGPU (graphics card): good." : "Your browser has no WebGPU, so it will run on the CPU: slow.");
  $("rowTUrl").hidden = !tp.custom; $("sTUrl").value = s.tUrl;
  $("rowTKey").hidden = !!tp.nokey; $("sTKey").value = s.tKeys[s.tProv] || "";
  const kl = $("tKeyLink"); kl.hidden = !(tp.keyUrl && tp.keyUrl.startsWith("https://")); if (!kl.hidden) kl.href = tp.keyUrl;
  $("rowTModel").hidden = !!tp.nomodel || tp.kind === "local" || tp.kind === "browser"; $("sTModel").value = s.tModels[s.tProv] ?? tp.model ?? "";
  $("sTLang").value = s.tLang; $("localBox").hidden = tp.kind !== "local";
  $("sLocalPreset").value = s.localPreset; $("sLocalCmd").value = s.localCmd; $("sAudioFmt").value = s.audioFmt;
  $("rNote").textContent = rp.kind === "account" ? (P.sample && !S.sampleDenied ? "Uses your claude.ai account. The first draft asks for your OK." : "Not available here.")
    : ARTIFACT ? "Goes through the Claude desktop app (curl)." : rp.cors === "maybe" ? "May not work from a browser (untested). If it fails, try Gemini, OpenAI, Anthropic, Groq or OpenRouter." : rp.nokey ? "" : "Called straight from your browser.";
  if (!ARTIFACT && (s.rProv === "ollama" || s.rProv === "lmstudio")) $("rNote").textContent += " Local servers must allow this site: for Ollama set OLLAMA_ORIGINS=* ; in LM Studio turn on CORS.";
  $("rowRBase").hidden = rp.kind !== "oai"; $("sRBase").value = s.rBases[s.rProv] ?? rp.base ?? "";
  $("rowRKey").hidden = rp.kind === "account" || !!rp.nokey; $("sRKey").value = s.rKeys[s.rProv] || "";
  const rl = $("rKeyLink"); rl.hidden = !(rp.keyUrl && rp.keyUrl.startsWith("https://")); if (!rl.hidden) rl.href = rp.keyUrl;
  $("rowRModel").hidden = rp.kind === "account"; $("sRModel").value = s.rModels[s.rProv] ?? rp.model ?? "";
  $("sStyle").value = s.style; $("sLength").value = s.length; $("sClipMode").value = s.clipMode; $("sBg").value = s.socialsBg; $("sOutDir").value = s.outDir; $("sSite").value = s.site;
  s.presets.forEach((n, i) => ($("sP" + i).value = n));
  $("saveDesk").hidden = !hasFs();
  $("saveWeb").hidden = ARTIFACT;
  const canDir = !ARTIFACT && "showDirectoryPicker" in window;
  $("dirPick").hidden = !canDir; $("dirClear").hidden = !dirHandle;
  $("dirTxt").textContent = ARTIFACT ? "" : dirHandle ? `Files go into the folder "${dirHandle.name}" (one sub-folder per video).` : canDir ? "Files are saved as normal downloads. You can pick a folder instead (Chrome/Edge)." : "Files are saved as normal downloads.";
}
function bind(id, fn, ev = "input") { $(id).addEventListener(ev, (e) => { fn(e.target.value); saveSettings(); renderPipeline(); }); }
bind("sTProv", (v) => { S.settings.tProv = v; renderSettingsFields(); renderTracks(); renderHw(); }, "change");
bind("sRProv", (v) => { S.settings.rProv = v; renderSettingsFields(); }, "change");
bind("sTUrl", (v) => (S.settings.tUrl = v.trim()));
bind("sTKey", (v) => (S.settings.tKeys[S.settings.tProv] = v.trim()));
bind("sTModel", (v) => (S.settings.tModels[S.settings.tProv] = v.trim()));
bind("sTLang", (v) => (S.settings.tLang = v.trim()));
bind("sBModel", (v) => { S.settings.bModel = v; renderHw(); renderSettingsFields(); }, "change");
bind("sLocalCmd", (v) => { S.settings.localCmd = v; S.settings.localPreset = ""; $("sLocalPreset").value = ""; });
bind("sAudioFmt", (v) => (S.settings.audioFmt = v), "change");
bind("sLocalPreset", (v) => { S.settings.localPreset = v; if (LOCAL[v]) { S.settings.localCmd = LOCAL[v].cmd; S.settings.audioFmt = LOCAL[v].fmt; $("sLocalCmd").value = LOCAL[v].cmd; $("sAudioFmt").value = LOCAL[v].fmt; } }, "change");
bind("sRBase", (v) => (S.settings.rBases[S.settings.rProv] = v.trim()));
bind("sRKey", (v) => (S.settings.rKeys[S.settings.rProv] = v.trim()));
bind("sRModel", (v) => (S.settings.rModels[S.settings.rProv] = v.trim()));
bind("sStyle", (v) => (S.settings.style = v), "change");
bind("sLength", (v) => (S.settings.length = v), "change");
bind("sClipMode", (v) => { S.settings.clipMode = v; renderClipbar(); }, "change");
bind("sBg", (v) => (S.settings.socialsBg = v), "change");
bind("sSite", (v) => (S.settings.site = v.trim()));
bind("sOutDir", (v) => { S.settings.outDir = v.trim() || DEFAULTS.outDir; renderClipbar(); });
for (let i = 0; i < 4; i++) bind("sP" + i, (v) => { const n = Math.round(+v); if (n >= 1 && n <= 600) { S.settings.presets[i] = n; renderClipbar(); } });
for (const [btn, inp] of [["sTKeyShow", "sTKey"], ["sRKeyShow", "sRKey"]]) $(btn).addEventListener("click", () => {
  const show = $(inp).type === "password"; $(inp).type = show ? "text" : "password"; $(btn).textContent = show ? "Hide" : "Show"; $(btn).setAttribute("aria-pressed", String(show));
});
$("qProv").addEventListener("change", (e) => { S.settings.tProv = e.target.value; saveSettings(); renderSettingsFields(); renderHw(); renderPipeline(); });
$("dirPick").addEventListener("click", async () => {
  try {
    const h = await window.showDirectoryPicker({ id: "aggy-exegesis", mode: "readwrite" });
    dirHandle = h; await idb.put("kv", "dir", h);
    toast(`Saving into "${h.name}" from now on.`, "ok");
  } catch (e) { if (e?.name !== "AbortError") toast("Couldn't use that folder: " + errText(e), "error"); }
  renderSettingsFields(); renderClipbar();
});
$("dirClear").addEventListener("click", async () => { dirHandle = null; await idb.del("kv", "dir"); renderSettingsFields(); renderClipbar(); });
$("wipeKeys").addEventListener("click", (e) => confirmClick(e.currentTarget, "Forget every key?", () => {
  Object.assign(S.settings, { tKeys: {}, rKeys: {} }); saveSettings(); renderSettingsFields(); toast("All API keys forgotten.");
}));
$("setBtn").addEventListener("click", openSettings);
$("setClose").addEventListener("click", closeSettings);
for (const id of ["settings", "library", "preview"]) $(id).addEventListener("pointerdown", (e) => { if (e.target === $(id)) { $(id).hidden = true; if (id === "settings") closeSettings(); } });

/* ============================ wiring ============================ */
$("pickBtn").addEventListener("click", (e) => { e.stopPropagation(); S.pendingOpen = null; $("fileIn").click(); });
$("drop").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
$("drop").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileIn").click(); } });
$("changeBtn").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
async function takeFiles(files) {
  const vids = [...files].filter((f) => /^video\//.test(f.type) || /\.(mkv|mp4|mov|flv|webm|m4v|ts)$/i.test(f.name));
  if (!vids.length) { if (files.length) toast("That isn't a video file. Drop an OBS recording (MKV or MP4).", "error"); return; }
  const pending = S.pendingOpen; S.pendingOpen = null;
  if (pending) return loadFile(vids[0], pending);
  if (vids.length > 1) return addRecordings(vids);
  return loadFile(vids[0]);
}
$("fileIn").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; takeFiles(f); });
addEventListener("dragover", (e) => { e.preventDefault(); $("drop").classList.add("over"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
addEventListener("drop", (e) => { e.preventDefault(); $("drop").classList.remove("over"); const f = e.dataTransfer?.files; if (f?.length) takeFiles(f); });
$("playBtn").addEventListener("click", togglePlay);
video.addEventListener("click", togglePlay);
$("speed").addEventListener("change", (e) => (video.playbackRate = +e.target.value));
$("audioTrack").addEventListener("change", (e) => { S.audioTrack = +e.target.value; S.trackManual = true; schedulePersist(); });
$("goBtn").addEventListener("click", runTranscribe);
$("cancelBtn").addEventListener("click", cancelBusy);
$("inBtn").addEventListener("click", () => { S.inPt = video.currentTime; renderClipbar(); requestDraw(); });
$("outBtn").addEventListener("click", () => { S.outPt = video.currentTime; renderClipbar(); requestDraw(); });
function saveRange() {
  if (!needFile("cut clips")) return;
  if (S.inPt == null || S.outPt == null) return toast("Set an in point [ and an out point ] first.", "error");
  const a = Math.min(S.inPt, S.outPt), b = Math.max(S.inPt, S.outPt), c = addClip(a, b);
  if (c) exportClip(c);
}
$("saveRange").addEventListener("click", saveRange);
$("kbBtn").addEventListener("click", () => { const h = !$("kbPop").hidden; $("kbPop").hidden = h; $("kbBtn").setAttribute("aria-expanded", String(!h)); });
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    for (const id of ["settings", "library", "preview"]) if (!$(id).hidden) { $(id).hidden = true; if (id === "settings") closeSettings(); }
    if (!$("kbPop").hidden) { $("kbPop").hidden = true; $("kbBtn").setAttribute("aria-expanded", "false"); }
    return;
  }
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey || !S.file || !$("settings").hidden || !$("library").hidden || !$("preview").hidden) return;
  const k = e.key; let used = true;
  if (k === " ") { if (t.tagName === "BUTTON") return; togglePlay(); }
  else if (k === "ArrowLeft") seek(video.currentTime - (e.shiftKey ? 1 : 5));
  else if (k === "ArrowRight") seek(video.currentTime + (e.shiftKey ? 1 : 5));
  else if (k === "," && video.paused) seek(video.currentTime - 1 / 30);
  else if (k === "." && video.paused) seek(video.currentTime + 1 / 30);
  else if (/^[1-4]$/.test(k)) presetClip(S.settings.presets[+k - 1]);
  else if (k === "[") { S.inPt = video.currentTime; renderClipbar(); requestDraw(); }
  else if (k === "]") { S.outPt = video.currentTime; renderClipbar(); requestDraw(); }
  else if (k === "c" || k === "C") saveRange();
  else if (k === "m" || k === "M") openMarker();
  else if (k === "p" || k === "P") pinPoint(video.currentTime, curQuote());
  else used = false;
  if (used) e.preventDefault();
});
addEventListener("beforeunload", (e) => { persistNow(); if (S.busy) { e.preventDefault(); e.returnValue = ""; } });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") persistNow(); });

/* ============================ boot ============================ */
{ const raw = lsGet("rd:settings"); if (raw) { try { S.settings = mergeSettings(JSON.parse(raw)); } catch {} } }
renderMode(); renderSettingsFields(); renderClipbar(); renderPipeline();
(async () => {
  await loadQueue();
  await allSessions();
  renderRecent(); renderLibBadge();
})();
initPlatform().catch((e) => { renderMode(); toast("Startup problem: " + errText(e), "error"); });

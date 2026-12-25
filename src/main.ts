// Aggy Exegesis: one codebase, two builds.
//   web build      → static site / installable PWA; calls providers with fetch,
//                    in-browser Whisper, IndexedDB, normal downloads.
//   artifact build → single HTML file published as a Claude Artifact; uses the
//                    viewer's Claude account (sample), the desktop app's curl and
//                    files (desktop), and the downloads capability.
import "./style.css";
import { applyAiPoints, BUCKET_GROUPS, RAPID_BUCKETS, bucketLabel, bucketsFor, deletePoint, emptyPoints, filterPoints, newPoint, parsePoints, shotName, updatePoint, type Mode, type Point, type PointsFile } from "./points";
import { applyDraft, emptyReview, fmtStamp, parseReview, renderPage, sectionBuckets, unreviewedDrafts, type ReviewFile } from "./review";
import { chooseSlug, hookLine, itchComment, normalizeSiteBase, renderIndex, reviewUrl, upsertEntry } from "./publish";
import { enqueue, isMediaFile, newSessionId, nextInQueue, parseQueue, searchRows, toRows, type LibraryRow, type Status } from "./library";
import { clipFileName, fmtBytes, gradientFrom, lengthWarnings, planClip, FALLBACK_GRADIENT, SOCIALS_MAX_LEN, type BgMode } from "./clip";
import { chunkRanges } from "./transcript";
import { fixLines, fixText, isGameLine, quoteIsGame, exegesisBuckets, exegesisPrompt, parseClock, parseExegesis, reviewMarkdown, type Length, type Seg, type Style, type Fix } from "./exegesis";
import {
  BROWSER_MODELS, ROLES, RP, TP, apiErrorText, browserEta, encodeTrack, guessRoles, keepTracks, parseAssembly, parseDeepgram,
  parseEleven, parseOpenAI, parseSubs, parseTranscriptFile, toSRT, transcribeTrack, type ClipAudio, type Role, type TProv,
} from "./providers";
import { cutClip, encodeClip, extractAudio, grabFrame, probe, remuxToMp4, sampleColors, type Cancel, type TrackMeta } from "./media";
import { zip, type ZipEntry } from "./zip";
import { idb, persistStorage } from "./store";

const ARTIFACT = import.meta.env.MODE === "artifact";
// Build-time guard so the artifact build drops in-browser Whisper (and its worker) entirely.
const loadWhisper = () => (import.meta.env.MODE === "artifact" ? Promise.reject(new Error("In-browser Whisper isn't available inside Claude.")) : import("./local-whisper"));

/* ============================ types ============================ */
type ClipTarget = "orig" | "discord" | "chan" | "socials";
type ClipStatus = "ready" | "suggested" | "saving" | "saved" | "error";
type PipeState = "idle" | "active" | "done" | "error";
type TabId = "T" | "R" | "C" | "M";

interface ClipItem {
  id: string;
  start: number;
  end: number;
  title: string;
  why?: string;
  status: ClipStatus;
  target?: ClipTarget;
  audio?: ClipAudio;
  ai?: boolean;
  file?: string;
  error?: string;
  progress?: number;
}
interface MarkerItem { id: string; t: number; note: string }
interface ChapterItem { t: number; title: string }
interface PartialTr {
  provider: string;
  model: string;
  track: number;
  chunk: number;
  n: number;
  done: Record<number, Seg[]>;
  complete: boolean;
}
interface Settings {
  tProv: string;
  tKeys: Record<string, string>;
  tModels: Record<string, string>;
  tUrl: string;
  tLang: string;
  bModel: string;
  rProv: string;
  rKeys: Record<string, string>;
  rModels: Record<string, string>;
  rBases: Record<string, string>;
  style: Style;
  length: Length;
  presets: [number, number, number, number];
  clipMode: "lossless" | "accurate";
  clipAudio: ClipAudio;
  socialsBg: BgMode;
  outDir: string;
  localPreset: "" | "wcpp" | "fw" | "ow";
  localCmd: string;
  audioFmt: "wav" | "ogg";
  site: string;
  pinBucket: string;
}
interface SessionRecord {
  id: string;
  title: string;
  event: string;
  date: string;
  mode: Mode;
  fileName: string;
  size: number;
  duration: number;
  res: string;
  width: number;
  height: number;
  tracks: TrackMeta[];
  roles: Record<number, Role>;
  audioTrack: number;
  trackManual: boolean;
  segments: Seg[];
  markers: MarkerItem[];
  clips: ClipItem[];
  chapters: ChapterItem[];
  fixes?: Fix[];
  points: PointsFile;
  review: ReviewFile;
  notes: string;
  tr: PartialTr | null;
  updated?: string;
}
interface AppState {
  settings: Settings;
  sid: string | null;
  file: File | null;
  name: string;
  base: string;
  size: number;
  duration: number;
  res: string;
  width: number;
  height: number;
  tracks: TrackMeta[];
  roles: Record<number, Role>;
  audioTrack: number;
  trackManual: boolean;
  segments: Seg[];
  markers: MarkerItem[];
  clips: ClipItem[];
  chapters: ChapterItem[];
  fixes: Fix[];
  points: PointsFile;
  rv: ReviewFile;
  mode: Mode;
  title: string;
  event: string;
  notes: string;
  date: string;
  tr: PartialTr | null;
  objUrl: string | null;
  inPt: number | null;
  outPt: number | null;
  tab: TabId;
  busy: null | "remux" | "transcribe" | "draft" | "download";
  cancel: Cancel;
  proc: ChildProcessHandle | null;
  abort: AbortController | null;
  pipe: { extract: PipeState; transcribe: PipeState; draft: PipeState };
  prog: number | null;
  status: string;
  previewEnd: number | null;
  markerAt: number | null;
  sampleDenied: boolean;
  loaded: boolean;
  warnedClean: boolean;
  warnedStore: boolean;
  pendingOpen: string | null;
}

interface ChildProcessStream { on(ev: "data", fn: (chunk: string | Uint8Array) => void): void }
interface ChildProcessHandle {
  stdout: ChildProcessStream;
  stderr: ChildProcessStream;
  on(ev: "error", fn: (err: unknown) => void): void;
  on(ev: "close", fn: (code: number | null) => void): void;
  kill(): void;
}
interface ClaudeSample {
  (prompt: string | { role: "user" | "assistant"; content: string }[], opts: { signal?: AbortSignal; modelTier?: string; cache?: boolean; onText?: (ev: { text: string }) => void }): Promise<{ text: string; truncated?: boolean }>;
  limits(): Promise<{ modelTiers?: string[]; maxPromptBytes?: number }>;
}
interface ClaudeDownloads { save(opts: { filename: string; data: Blob }): Promise<unknown> }
interface ClaudeDesktop {
  os: { platform(): Promise<string>; homedir(): Promise<string>; tmpdir(): Promise<string> };
  permissions: { state(name: string): Promise<string>; request(names: string[]): Promise<unknown>; manage(): Promise<unknown> };
  install?: { state(): Promise<string>; request(): Promise<unknown> };
  fs?: {
    readFile(path: string, enc: "utf8"): Promise<string>;
    writeFile(path: string, data: Uint8Array | string): Promise<void>;
    mkdir(path: string, opts?: { recursive?: boolean }): Promise<void>;
    readdir(path: string): Promise<(string | { name: string })[]>;
    rm(path: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void>;
  };
  childProcess?: {
    spawn(cmd: string, args: string[], opts: Record<string, unknown>): ChildProcessHandle;
    exec(cmd: string, opts: { timeout?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
  };
  shell: { showItemInFolder(path: string): void };
  app?: { dock?: { setIcon(dataUrl: string): Promise<unknown> | void } };
}
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice?: Promise<unknown>;
}
interface DirHandle {
  name: string;
  queryPermission?(opts: { mode: string }): Promise<PermissionState>;
  requestPermission?(opts: { mode: string }): Promise<PermissionState>;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  }>;
}
interface WindowWithExtras extends Window {
  claude?: { use(cap: string): Promise<unknown> };
  showDirectoryPicker?(opts?: { id?: string; mode?: string }): Promise<DirHandle>;
  launchQueue?: { setConsumer(fn: (params: { files?: { getFile(): Promise<File> }[] }) => void): void };
}
interface VideoWithTracks extends HTMLVideoElement {
  audioTracks?: { length: number; [index: number]: { enabled: boolean } };
}
interface NavigatorWithGpu extends Navigator {
  gpu?: { requestAdapter(): Promise<unknown> };
}
interface PlatformState {
  sample: ClaudeSample | null;
  dl: ClaudeDownloads | null;
  desktop: ClaudeDesktop | null;
  perm: string;
  install: string | null;
  os: string;
  home: string;
  ready: boolean;
  webgpu: boolean | null;
  /** Whisper models already saved in this browser (unset until checked). */
  models?: Set<string>;
  pwa: BeforeInstallPromptEvent | null;
}

const win = window as WindowWithExtras;

/* ============================ helpers ============================ */
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const $in = (id: string) => $<HTMLInputElement | HTMLTextAreaElement>(id);
const $sel = (id: string) => $<HTMLSelectElement>(id);
const $btn = (id: string) => $<HTMLButtonElement>(id);
type Child = Node | string | number | boolean | null | undefined | Child[];
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = String(v ?? "");
    else if (k === "text") e.textContent = String(v ?? "");
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v as EventListener);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  const appendKids = (items: Child[]) => {
    for (const k of items) {
      if (Array.isArray(k)) appendKids(k);
      else if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  };
  appendKids(kids);
  return e;
}
const fmt = (sec: number) => fmtStamp(sec);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const rid = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const safeName = (s: string) => String(s).replace(/[\\/:*?"<>|]+/g, "_").replace(/^\.+/, "").trim() || "video";
const slug = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "clip";
const norm = (p: string) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
const dirname = (p: string) => p.replace(/\/[^/]*$/, "");
const errText = (e: unknown): string => {
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; text?: unknown };
    if (o.message) return String(o.message);
    if (o.text) return String(o.text);
  }
  return String(e);
};
const isCancel = (e: unknown): boolean => {
  const o = e && typeof e === "object" ? (e as { name?: unknown; code?: unknown }) : {};
  return S.cancel.cancelled || /^Cancelled$/.test(errText(e)) || o.name === "AbortError" || o.code === "cancelled";
};
const blobToDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
function dataUrlToBlob(url: unknown): Blob | null {
  if (typeof url !== "string") return null;
  const m = url.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  } catch {
    return null;
  }
}

/* ============================ state ============================ */
const DEFAULTS: Settings = {
  tProv: ARTIFACT ? "groq" : "browser", tKeys: {}, tModels: {}, tUrl: "", tLang: "", bModel: "Xenova/whisper-base",
  rProv: ARTIFACT ? "account" : "chat", rKeys: {}, rModels: {}, rBases: {},
  style: "dev", length: "standard", presets: [10, 15, 30, 60], clipMode: "lossless", clipAudio: "commentary", socialsBg: "fit",
  outDir: "~/Videos/Aggy Exegesis", localPreset: "wcpp", localCmd: "", audioFmt: "wav", site: "", pinBucket: "character",
};
const fresh = () => ({
  sid: null as string | null, file: null as File | null, name: "", base: "", size: 0, duration: 0, res: "", width: 0, height: 0,
  tracks: [] as TrackMeta[], roles: {} as Record<number, Role>, audioTrack: 1, trackManual: false,
  segments: [] as Seg[], markers: [] as MarkerItem[], clips: [] as ClipItem[], chapters: [] as ChapterItem[], fixes: [] as Fix[],
  points: emptyPoints(), rv: emptyReview(), mode: "full" as Mode, title: "", event: "", notes: "", date: "", tr: null as PartialTr | null,
});
const S: AppState = {
  settings: structuredClone(DEFAULTS), ...fresh(),
  objUrl: null, inPt: null, outPt: null, tab: "T", busy: null, cancel: { conv: null, cancelled: false }, proc: null, abort: null,
  pipe: { extract: "idle", transcribe: "idle", draft: "idle" }, prog: 0, status: "Ready.",
  previewEnd: null, markerAt: null, sampleDenied: false, loaded: false, warnedClean: false, warnedStore: false, pendingOpen: null,
};
const P: PlatformState = { sample: null, dl: null, desktop: null, perm: "unavailable", install: null, os: "", home: "", ready: false, webgpu: null, pwa: null };
const hasFs = () => !!(P.desktop && P.desktop.fs);
const fileCache = new Map<string, File>(); // session id → File (this page's lifetime only)
let sessionsCache: SessionRecord[] = []; // last loaded session records (library)
let queue: string[] = [];
let dirHandle: DirHandle | null = null; // web: File System Access folder
const video = $<VideoWithTracks>("video");

/* ============================ settings storage ============================ */
function lsGet(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
const SETTINGS_PATH = "~/.aggy-exegesis/settings.json";
const LOCAL = {
  wcpp: { cmd: 'whisper-cli -m "~/whisper-models/ggml-base.en.bin" -f "{audio}" -osrt -of "{outbase}"', fmt: "wav" },
  fw: { cmd: 'whisper-ctranslate2 "{audio}" --model small --output_format srt --output_dir "{outdir}"', fmt: "ogg" },
  ow: { cmd: 'whisper "{audio}" --model small --output_format srt --output_dir "{outdir}"', fmt: "ogg" },
} as const;
function expand(p: string) {
  p = String(p || "");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = P.home + p.slice(1);
  return norm(p);
}
const expandTpl = (t: string) => t.replace(/(^|[\s"'=])~\//g, (_m, a: string) => a + P.home + "/");
function mergeSettings(saved: unknown): Settings {
  const d = structuredClone(DEFAULTS);
  if (!saved || typeof saved !== "object") return d;
  const rec = saved as Record<string, unknown>;
  for (const k of Object.keys(d) as (keyof Settings)[]) if (rec[k] !== undefined) (d as unknown as Record<string, unknown>)[k] = rec[k];
  if (!Array.isArray(d.presets) || d.presets.length !== 4) d.presets = [...DEFAULTS.presets] as [number, number, number, number];
  for (const k of ["tKeys", "tModels", "rKeys", "rModels", "rBases"] as const) if (!d[k] || typeof d[k] !== "object") d[k] = {};
  if (!TP[d.tProv] || (ARTIFACT && d.tProv === "browser") || (!ARTIFACT && d.tProv === "local")) d.tProv = DEFAULTS.tProv;
  if (!RP[d.rProv] || (!ARTIFACT && d.rProv === "account")) d.rProv = DEFAULTS.rProv;
  // A service with no key can't do anything, so fall back to the way that needs none.
  const rp = RP[d.rProv];
  if (rp.kind !== "account" && !rp.nokey && !rp.keyOptional && !d.rKeys[d.rProv]) d.rProv = DEFAULTS.rProv;
  if (!BROWSER_MODELS.some((m) => m.id === d.bModel)) d.bModel = DEFAULTS.bModel;
  if (!d.localCmd) d.localCmd = LOCAL.wcpp.cmd;
  return d;
}
async function loadSettings() {
  let saved: unknown = null;
  if (hasFs()) { try { saved = JSON.parse(await P.desktop!.fs!.readFile(expand(SETTINGS_PATH), "utf8")); } catch { /* none yet */ } }
  if (!saved) { const raw = lsGet("rd:settings"); if (raw) { try { saved = JSON.parse(raw); } catch {} } }
  S.settings = mergeSettings(saved);
}
let setTimer = 0;
function saveSettings() {
  clearTimeout(setTimer);
  setTimer = window.setTimeout(async () => {
    const json = JSON.stringify(S.settings, null, 2);
    if (hasFs()) {
      try { const p = expand(SETTINGS_PATH); await P.desktop!.fs!.mkdir(dirname(p), { recursive: true }); await P.desktop!.fs!.writeFile(p, json); return; }
      catch (e) { toast("Couldn't save the settings file: " + errText(e), "error"); }
    }
    if (!lsSet("rd:settings", json)) toast("This browser blocked saving settings. They'll be forgotten when you close the tab.", "error");
  }, 300);
}

/* ============================ sessions (IndexedDB) ============================ */
function record(): SessionRecord {
  return {
    id: S.sid!, title: S.title, event: S.event, date: S.date, mode: S.mode, fileName: S.name, size: S.size, duration: S.duration, res: S.res,
    width: S.width, height: S.height, tracks: S.tracks, roles: S.roles, audioTrack: S.audioTrack, trackManual: S.trackManual,
    segments: S.segments, markers: S.markers, clips: S.clips.map((c) => ({ ...c, progress: undefined, status: c.status === "saving" ? (c.file ? "saved" : c.ai ? "suggested" : "ready") : c.status })),
    chapters: S.chapters, fixes: S.fixes, points: S.points, review: S.rv, notes: S.notes, tr: S.tr, updated: new Date().toISOString(),
  };
}
let persistTimer = 0;
function schedulePersist() {
  if (!S.sid || !S.loaded) return;
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(persistNow, 800);
}
async function persistNow() {
  clearTimeout(persistTimer);
  if (!S.sid || !S.loaded) return;
  const rec = record();
  const idx = sessionsCache.findIndex((r) => r.id === rec.id);
  if (idx >= 0) sessionsCache[idx] = rec;
  else sessionsCache.push(rec);
  renderLibBadge();
  const ok = await idb.put("sessions", S.sid, rec);
  if (!ok && !S.warnedStore) { S.warnedStore = true; toast("This browser won't let the app save your work (private window or storage blocked). Save the project from the Library to keep it.", "error"); }
  if (hasFs() && (S.segments.length || S.points.points.length)) { try { await writeOut("project.json", JSON.stringify(rec, null, 2)); } catch { /* quiet */ } }
}
async function allSessions() {
  sessionsCache = (await idb.all<SessionRecord>("sessions")).filter((r) => r && r.id);
  return sessionsCache;
}
function summaryOf(r: SessionRecord) {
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
function libraryRows(): LibraryRow[] { return toRows(sessionsCache.map(summaryOf)); }
async function createSession(file: File): Promise<string> {
  const all = await allSessions();
  const id = newSessionId(file.name, new Date(), new Set(all.map((r) => r.id)));
  const base = file.name.replace(/\.[^.]+$/, "");
  const rec: SessionRecord = {
    id, title: base.replace(/[_]+/g, " "), event: "", date: new Date().toISOString(), mode: "full", fileName: file.name, size: file.size,
    duration: 0, res: "", width: 0, height: 0, tracks: [], roles: {}, audioTrack: 1, trackManual: false,
    segments: [], markers: [], clips: [], chapters: [], points: emptyPoints(), review: emptyReview(), notes: "", tr: null, updated: new Date().toISOString(),
  };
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
  await idb.put("sessions", id, rec);
  sessionsCache.push(rec);
  return id;
}
async function findSessionFor(file: File) {
  const all = await allSessions();
  return all.filter((r) => r.fileName === file.name && r.size === file.size).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]?.id || null;
}
async function loadQueue() { queue = parseQueue(JSON.stringify((await idb.get("kv", "queue")) || [])); }
const saveQueue = () => idb.put("kv", "queue", queue);

/* ============================ saving files ============================ */
const projDir = (dirName = S.base || S.title) => `${expand(S.settings.outDir)}/${safeName(dirName)}`;
async function writeOut(name: string, data: Blob | Uint8Array | string, dirName?: string) {
  const path = `${projDir(dirName)}/${name}`;
  await P.desktop!.fs!.mkdir(dirname(path), { recursive: true });
  await P.desktop!.fs!.writeFile(path, data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data);
  return path;
}
async function writeDir(name: string, blob: Blob, dirName?: string) {
  if (!dirHandle) throw new Error("no folder selected");
  if (await dirHandle.queryPermission?.({ mode: "readwrite" }) !== "granted") {
    if (await dirHandle.requestPermission?.({ mode: "readwrite" }) !== "granted") throw new Error("permission to the folder was not given");
  }
  let dir = await dirHandle.getDirectoryHandle(safeName(dirName || S.base || S.title), { create: true });
  const parts = name.split("/");
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
}
function anchorDownload(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: filename, style: "display:none" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** Save a file the user asked for. `name` may contain a sub-folder ("clips/x.mp4"). Returns a label for the toast. */
async function saveOut(name: string, data: Blob | Uint8Array | string, mime?: string | null, quiet?: boolean, dirName?: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime || "application/octet-stream" });
  const flat = name.split("/").pop() || name;
  try {
    if (hasFs()) {
      const path = await writeOut(name, blob, dirName);
      if (!quiet) toast("Saved " + flat, "ok", { label: "Show in folder", fn: () => P.desktop!.shell.showItemInFolder(path) });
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
        await writeDir(name, blob, dirName);
        if (!quiet) toast(`Saved ${flat} into ${dirHandle.name}/${safeName(dirName || S.base || S.title)}`, "ok");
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
async function initPlatform(bootReady: Promise<void>) {
  if (ARTIFACT) {
    for (let i = 0; i < 30 && !win.claude?.use; i++) await sleep(100);
    if (win.claude?.use) {
      const get = async <T>(n: string): Promise<T | null> => { try { return (await win.claude!.use(n)) as T; } catch { return null; } };
      [P.sample, P.dl, P.desktop] = await Promise.all([get<ClaudeSample>("sample"), get<ClaudeDownloads>("downloads"), get<ClaudeDesktop>("desktop")]);
    }
  } else {
    if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("./sw.js").catch(() => {});
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); P.pwa = e as BeforeInstallPromptEvent; renderMode(); });
    addEventListener("appinstalled", () => { P.pwa = null; renderMode(); toast("Installed. Open Aggy Exegesis from your apps any time.", "ok"); });
    persistStorage();
    try { dirHandle = (await idb.get<DirHandle>("kv", "dir")) || null; } catch { dirHandle = null; }
    win.launchQueue?.setConsumer(async (params) => {
      if (!params?.files?.length) return;
      await bootReady;
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      if (files.length) void takeFiles(files);
    });
  }
  await refreshDesktop();
  P.ready = true;
  void hasWebGPUCheck();
  renderAll();
  drawDockIcon();
}
async function hasWebGPUCheck() {
  if (ARTIFACT) return;
  try { const gpu = (navigator as NavigatorWithGpu).gpu; P.webgpu = !!gpu && !!(await gpu.requestAdapter()); } catch { P.webgpu = false; }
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
    const g = c.getContext("2d"); if (!g) return;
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
function setNotice(text: string, btnLabel?: string, fn?: () => void) {
  $("notice").hidden = !text;
  $("noticeTxt").textContent = text || "";
  const b = $btn("noticeBtn");
  b.hidden = !btnLabel;
  b.textContent = btnLabel || "";
  b.onclick = fn || null;
}
function renderMode() {
  const chip = $("modeChip"); let txt: string, cls = "";
  if (!ARTIFACT) {
    const standalone = matchMedia("(display-mode: standalone)").matches;
    txt = standalone ? "Installed app" : "Web app"; cls = "ok";
    $("installBtn").hidden = !P.pwa; $("installBtn").textContent = "Install app";
    $("permBtn").hidden = true;
  } else {
    if (hasFs()) { txt = "Claude desktop app"; cls = "ok"; }
    else if (P.desktop && P.perm === "prompt") { txt = "Needs permission"; cls = "warn"; }
    else if (P.desktop && P.perm === "denied") { txt = "No file access"; cls = "warn"; }
    else txt = "Inside Claude";
    $("permBtn").hidden = !(P.desktop && !hasFs() && (P.perm === "prompt" || P.perm === "denied"));
    $("permBtn").textContent = P.perm === "denied" ? "Manage permissions" : "Allow file & command access";
    $("installBtn").hidden = !(P.desktop && !hasFs() && P.install === "available");
    if (!hasFs() && !S.file && $("main").hidden)
      setNotice("Inside Claude in a browser, writing a transcript needs the Claude desktop app. You can bring a transcript you already have, and Claude fills the review from it.");
    else if (hasFs() && ($("noticeTxt").textContent || "").startsWith("Inside Claude")) setNotice("");
  }
  chip.hidden = !ARTIFACT; chip.className = "chip " + cls; $("modeTxt").textContent = txt;
}
$("permBtn").addEventListener("click", () => {
  const d = P.desktop; if (!d) return;
  const p = P.perm === "denied" ? d.permissions.manage() : d.permissions.request(["full-access"]);
  Promise.resolve(p).then(async () => {
    try { P.desktop = ((await win.claude!.use("desktop")) as ClaudeDesktop | null) || d; } catch {}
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
  try { Promise.resolve(P.desktop?.install?.request()).catch((e) => toast(errText(e), "error")); } catch (e) { toast(errText(e), "error"); }
});

/* ============================ toasts / ui utils ============================ */
/** Loading placeholder rows (Material habit): grey shapes where content is coming. */
function skeleton(rows = 4) {
  const w = el("div", { class: "skeleton", role: "status", "aria-busy": "true" }, el("span", { class: "sr", text: "Loading…" }));
  for (let i = 0; i < rows; i++) w.append(el("div", { class: "sk-row", "aria-hidden": "true" }));
  return w;
}
function toast(msg: string, kind?: "ok" | "error", action?: { label: string; fn: () => void } | null) {
  const t = el("div", { class: "toast" + (kind === "error" ? " error" : ""), role: kind === "error" ? "alert" : "status" }, el("span", { text: msg }));
  if (action) t.append(el("button", { type: "button", text: action.label, onclick: () => { action.fn(); t.remove(); } }));
  t.append(el("button", { type: "button", text: "×", "aria-label": "Dismiss", onclick: () => t.remove() }));
  document.querySelectorAll("#toasts .toast:not(.error):not(.undo)").forEach((x) => x.remove());
  $("toasts").append(t);
  setTimeout(() => t.remove(), kind === "error" ? 12000 : 5000);
}
/**
 * Material-style undo (replaces "tap twice to confirm"). The change is
 * already applied; the toast offers Undo for 6 s. `commit` runs when the
 * window closes, when another undo toast replaces this one, or when the page
 * is left, so permanent work (deleting files) never runs before then.
 */
let pendingCommit: (() => void | Promise<void>) | null = null;
function flushUndo() { const f = pendingCommit; pendingCommit = null; if (f) void Promise.resolve().then(f).catch(() => {}); }
addEventListener("pagehide", flushUndo);
function undoToast(msg: string, undo: () => void, commit?: () => void | Promise<void>) {
  flushUndo();
  pendingCommit = commit ?? null;
  const t = el("div", { class: "toast undo", role: "status" }, el("span", { text: msg }));
  const close = () => { t.remove(); };
  t.append(el("button", { type: "button", class: "undo-btn", text: "Undo", onclick: () => { pendingCommit = null; close(); undo(); } }));
  t.append(el("button", { type: "button", text: "×", "aria-label": "Dismiss", onclick: () => { close(); flushUndo(); } }));
  $("toasts").append(t);
  setTimeout(() => { if (t.isConnected) { close(); flushUndo(); } }, 6000);
}
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); toast("Copied."); return; } catch {}
  const ta = el("textarea", { style: "position:fixed;opacity:0" }); ta.value = text; document.body.append(ta); ta.select();
  try { document.execCommand("copy"); toast("Copied."); } catch { toast("Copy failed. Select the text and copy it by hand.", "error"); }
  ta.remove();
}
/** Show "why" text (and an optional fix button) under a disabled control. */
function why(box: HTMLElement, text?: string | null, fixLabel?: string, fix?: () => void) {
  box.hidden = !text;
  box.textContent = text || "";
  if (text && fixLabel && fix) box.append(el("button", { class: "btn sm", type: "button", text: fixLabel, onclick: fix }));
}

/* ============================ http ============================ */
const SPAWN_ERR = (e: unknown) => /ENOENT/.test(errText(e)) ? new Error("curl isn't installed or isn't on PATH. Windows 10+ and macOS include it; on Linux install it with your package manager.") : (e instanceof Error ? e : new Error(errText(e)));
function spawnCollect(cmd: string, args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    let out = "", err = "";
    let p: ChildProcessHandle;
    try { p = P.desktop!.childProcess!.spawn(cmd, args, {}); } catch (e) { reject(SPAWN_ERR(e)); return; }
    S.proc = p;
    p.stdout.on("data", (c) => (out += String(c)));
    p.stderr.on("data", (c) => (err += String(c)));
    p.on("error", (e) => reject(SPAWN_ERR(e)));
    p.on("close", (code) => { if (S.proc === p) S.proc = null; resolve({ code, stdout: out, stderr: err }); });
  });
}
async function tmpDir() {
  const t = norm(await P.desktop!.os.tmpdir()) + "/aggy-exegesis";
  await P.desktop!.fs!.mkdir(t, { recursive: true });
  return t;
}
const useCurl = () => ARTIFACT && !!(P.desktop?.fs && P.desktop?.childProcess);
type FormItem = [string, string | { blob: Blob; filename: string; type: string }];
interface HttpOpts {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: FormItem[];
  body?: Blob;
  contentType?: string;
}
interface HttpResp { status: number; text: string }
/**
 * One HTTP request. form entries are [name, string] or [name, {blob, filename, type}];
 * body is a Blob. Inside Claude it goes through curl (page fetch is blocked there).
 */
async function http({ url, method = "POST", headers = {}, json, form, body, contentType }: HttpOpts): Promise<HttpResp> {
  if (S.cancel.cancelled) throw new Error("Cancelled");
  if (useCurl()) {
    const d = P.desktop!, fs = d.fs!, tmp = await tmpDir(), id = rid(), files: string[] = [];
    const tmpFile = async (blob: Blob, ext: string) => { const f = `${tmp}/${ext}-${id}-${files.length}`; files.push(f); await fs.writeFile(f, new Uint8Array(await blob.arrayBuffer())); return f; };
    const stripNL = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ");
    try {
      const hf = `${tmp}/h-${id}.txt`; files.push(hf);
      await fs.writeFile(hf, Object.entries(headers).map(([k, v]) => `${stripNL(k)}: ${stripNL(v)}`).join("\n") + "\n");
      const args = ["-sS", "-X", method, url, "-H", "@" + hf];
      if (json !== undefined) {
        const bf = await tmpFile(new Blob([JSON.stringify(json)]), "b");
        args.push("-H", "Content-Type: application/json", "--data-binary", "@" + bf);
      } else if (form) {
        for (const [n, v] of form) {
          if (typeof v === "string") args.push("--form-string", `${n}=${v}`);
          else args.push("-F", `${n}=@"${await tmpFile(v.blob, "f")}";type=${v.type};filename=${v.filename}`);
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
      for (const f of files) { try { await fs.rm(f, { force: true }); } catch {} }
    }
  }
  const reqHeaders: Record<string, string> = { ...headers };
  const init: RequestInit = { method, headers: reqHeaders, signal: S.abort?.signal };
  if (json !== undefined) { reqHeaders["Content-Type"] = "application/json"; init.body = JSON.stringify(json); }
  else if (form) {
    const fd = new FormData();
    for (const [n, v] of form) typeof v === "string" ? fd.append(n, v) : fd.append(n, v.blob, v.filename);
    init.body = fd;
  } else if (body) { reqHeaders["Content-Type"] = contentType || "application/octet-stream"; init.body = body; }
  let r: Response;
  try { r = await fetch(url, init); } catch (e) {
    if (isCancel(e)) throw new Error("Cancelled");
    const host = (() => { try { return new URL(url).host; } catch { return url; } })();
    if (ARTIFACT) throw new Error("Inside Claude, online services only work from the Claude desktop app with file & command access. Install this page as an app there, or use your Claude account and imported subtitles.");
    throw new Error(`Couldn't reach ${host} from the browser. Either your connection dropped or this provider doesn't accept requests from web pages. Try again, or pick another provider in Settings (Groq, OpenAI and Gemini work from the browser).`);
  }
  return { status: r.status, text: await r.text() };
}
function okOrThrow(r: HttpResp) { if (r.status < 200 || r.status >= 300) throw new Error(apiErrorText(r.status, r.text)); return r; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseJson(r: HttpResp, who: string): any { try { return JSON.parse(r.text); } catch { throw new Error(`${who} sent back something that isn't JSON: ${r.text.slice(0, 200)}`); } }

/* ============================ providers ============================ */
const tModel = () => S.settings.tModels[S.settings.tProv] || TP[S.settings.tProv].model || "";
const tKey = () => S.settings.tKeys[S.settings.tProv] || "";
const rModel = () => S.settings.rModels[S.settings.rProv] || RP[S.settings.rProv].model || "";
const rBase = () => (S.settings.rBases[S.settings.rProv] || RP[S.settings.rProv].base || "").replace(/\/+$/, "");
const rKey = () => S.settings.rKeys[S.settings.rProv] || "";
const tAvailable = (k: string) => (k === "browser" ? !ARTIFACT : k === "local" ? ARTIFACT : true);

interface ChunkBlob { blob: Blob; offset: number; dur: number }
async function tOpenAIKind(prov: TProv, pc: ChunkBlob) {
  const s = S.settings, url = prov.custom ? s.tUrl : prov.url;
  if (!url) throw new Error("Set the endpoint URL in Settings.");
  if (!/^https?:\/\//.test(url)) throw new Error("The endpoint URL must start with https://");
  if (!tModel()) throw new Error("Set a transcription model in Settings.");
  const form: FormItem[] = [["file", { blob: pc.blob, filename: "audio.ogg", type: "audio/ogg" }], ["model", tModel()]];
  if (!prov.noFmt) form.push(["response_format", "verbose_json"]);
  form.push([prov.gran || "timestamp_granularities[]", "segment"]);
  if (s.tLang) form.push(["language", s.tLang]);
  const r = okOrThrow(await http({ url, headers: tKey() ? { Authorization: "Bearer " + tKey() } : {}, form }));
  return parseOpenAI(parseJson(r, prov.short), pc.offset, pc.dur);
}
async function tDeepgram(pc: ChunkBlob) {
  let url = `https://api.deepgram.com/v1/listen?model=${encodeURIComponent(tModel() || "nova-3")}&smart_format=true&punctuate=true&utterances=true`;
  url += S.settings.tLang ? `&language=${encodeURIComponent(S.settings.tLang)}` : "&detect_language=true";
  const r = okOrThrow(await http({ url, headers: { Authorization: "Token " + tKey() }, body: pc.blob, contentType: "audio/ogg" }));
  return parseDeepgram(parseJson(r, "Deepgram"), pc.offset, pc.dur);
}
async function tAssembly(pc: ChunkBlob) {
  const H = { authorization: tKey() };
  const up = okOrThrow(await http({ url: "https://api.assemblyai.com/v2/upload", headers: H, body: pc.blob, contentType: "application/octet-stream" }));
  const body: Record<string, unknown> = { audio_url: parseJson(up, "AssemblyAI").upload_url };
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
async function tEleven(pc: ChunkBlob) {
  const form: FormItem[] = [["model_id", tModel() || "scribe_v1"], ["file", { blob: pc.blob, filename: "audio.ogg", type: "audio/ogg" }]];
  if (S.settings.tLang) form.push(["language_code", S.settings.tLang]);
  const r = okOrThrow(await http({ url: "https://api.elevenlabs.io/v1/speech-to-text", headers: { "xi-api-key": tKey() }, form }));
  return parseEleven(parseJson(r, "ElevenLabs"), pc.offset, pc.dur);
}
async function tLocalCmd(wavBlob: Blob) {
  const d = P.desktop!, fs = d.fs!, tmp = await tmpDir(), id = rid(), fmtA = S.settings.audioFmt === "ogg" ? "ogg" : "wav";
  const path = `${tmp}/a-${id}.${fmtA}`, outdir = `${tmp}/o-${id}`;
  try {
    await fs.writeFile(path, new Uint8Array(await wavBlob.arrayBuffer()));
    await fs.mkdir(outdir, { recursive: true });
    const cmd = expandTpl(S.settings.localCmd || LOCAL.wcpp.cmd).replaceAll("{audio}", path).replaceAll("{outdir}", outdir).replaceAll("{outbase}", `${outdir}/audio`);
    const r = await d.childProcess!.exec(cmd, { timeout: 4 * 3600 * 1000 });
    if (S.cancel.cancelled) throw new Error("Cancelled");
    if (r.code !== 0) throw new Error(`The Whisper command failed (exit ${r.code}). Is it installed? See Settings for install help.\n` + (r.stderr || r.stdout || "").trim().slice(-600));
    let srt: string | null = null;
    try { srt = await fs.readFile(`${outdir}/audio.srt`, "utf8"); } catch {}
    if (srt == null) {
      const f = (await fs.readdir(outdir)).map((x) => (typeof x === "string" ? x : x.name)).find((n) => /\.srt$/i.test(n));
      if (!f) throw new Error("The Whisper command finished but wrote no .srt file.\n" + (r.stderr || "").trim().slice(-400));
      srt = await fs.readFile(`${outdir}/${f}`, "utf8");
    }
    return parseSubs(srt);
  } finally {
    for (const f of [path, outdir]) { try { await fs.rm(f, { recursive: true, force: true }); } catch {} }
  }
}

/* ============================ media / loading ============================ */
let openSeq = 0;
async function addRecordings(files: File[]) {
  const ids: string[] = [];
  for (const f of files) {
    const id = (await findSessionFor(f)) || (await createSession(f));
    fileCache.set(id, f);
    ids.push(id);
  }
  queue = enqueue(queue, ids);
  await saveQueue();
  toast(`${files.length} recordings added. They are in the Library.`, "ok");
  await openSession(ids[0], files[0]);
  renderLibrary();
}
/** Start from a transcript alone. The recording can be added later. */
async function openTranscriptOnly(f: File) {
  try { parseTranscriptFile(await f.text(), f.name, 0); } catch (err) { toast("Import failed: " + errText(err), "error"); return; }
  const id = await createSession(f), rec = await idb.get<SessionRecord>("sessions", id);
  if (rec) await idb.put("sessions", id, { ...rec, fileName: "", size: 0 });
  await openSession(id);
  if (S.sid === id) await importTranscript(f);
}
async function loadFile(file: File, sid?: string) {
  if (!file) return;
  const id = sid || (await findSessionFor(file)) || (await createSession(file));
  let addingVideo = false, firstFile = false;
  if (sid) {
    const rec = await idb.get<SessionRecord>("sessions", sid);
    firstFile = !!rec && !rec.fileName;
    addingVideo = !!rec && !!rec.tracks?.length && !rec.width && (rec.fileName !== file.name || rec.size !== file.size);
    if (!addingVideo && rec && rec.fileName && (rec.fileName !== file.name || rec.size !== file.size))
      toast(`This review was made from "${rec.fileName}". Now using "${file.name}".`);
  }
  fileCache.set(id, file);
  await openSession(id, file);
  if (firstFile && S.sid === id && S.file === file) {
    S.name = file.name; S.size = file.size;
    await persistNow(); await allSessions(); renderAll();
  }
  // The video now stands in for the audio file, so the session is found by the video next time.
  if (addingVideo && S.sid === id && S.file === file && !audioOnly()) {
    S.name = file.name; S.size = file.size; S.base = file.name.replace(/\.[^.]+$/, "");
    await persistNow(); await allSessions(); renderAll();
    toast("Video added. If the times look off, it starts at a different moment than the audio.", "ok");
  }
}
/** Switch to a session. With no file, its transcript/points/review still open; video features ask for the recording. */
async function openSession(id: string, file?: File | null) {
  if (S.busy) { toast("Wait for this to finish, or cancel it first.", "error"); return; }
  const seq = ++openSeq;
  if (S.sid && S.loaded) await persistNow();
  const rec = await idb.get<SessionRecord>("sessions", id);
  if (seq !== openSeq) return;
  if (!rec) { toast("That review is gone.", "error"); return; }
  file = file || fileCache.get(id) || null;
  if (S.objUrl) { URL.revokeObjectURL(S.objUrl); S.objUrl = null; }
  video.pause();
  Object.assign(S, fresh(), {
    sid: id, file, name: rec.fileName || "", base: (rec.fileName || rec.title || "video").replace(/\.[^.]+$/, ""), size: rec.size || 0,
    duration: rec.duration || 0, res: rec.res || "", width: rec.width || 0, height: rec.height || 0, tracks: rec.tracks || [], roles: rec.roles || {},
    audioTrack: rec.audioTrack || 1, trackManual: !!rec.trackManual, segments: rec.segments || [], markers: rec.markers || [],
    clips: (rec.clips || []).map((c) => ({ ...c, status: (c.status === "saving" ? (c.file ? "saved" : c.ai ? "suggested" : "ready") : c.status) as ClipStatus })),
    chapters: rec.chapters || [], fixes: rec.fixes || [],
    points: parsePoints(JSON.stringify(rec.points || emptyPoints())), rv: parseReview(JSON.stringify(rec.review || emptyReview())),
    mode: rec.mode === "rapid" ? "rapid" : "full", title: rec.title || "", event: rec.event || "", notes: rec.notes || "", date: rec.date || new Date().toISOString(), tr: rec.tr || null,
  });
  opened.clear(); S.inPt = S.outPt = null; S.loaded = false; S.pendingOpen = null; S.warnedClean = false; S.markerAt = null;
  $in("trSearch").value = "";
  $("markerBar").hidden = true;
  S.pipe = { extract: "idle", transcribe: S.segments.length ? "done" : "idle", draft: Object.keys(S.rv.sections).length ? "done" : "idle" };
  S.prog = 0; S.status = S.segments.length ? `Transcript has ${S.segments.length} lines.` : "Ready.";
  $("remuxBanner").hidden = true;
  $("empty").hidden = true; $("main").hidden = false;
  S.tab = Object.keys(S.rv.sections).length ? "R" : "T";
  if (file) {
    S.objUrl = URL.createObjectURL(file); video.src = S.objUrl;
    setNotice("");
    try {
      const pr = await probe(file);
      if (seq !== openSeq) return;
      const sameTracks = S.tracks.length === pr.tracks.length;
      S.duration = pr.duration || S.duration; S.width = pr.width; S.height = pr.height;
      if (pr.width) S.res = `${pr.width}×${pr.height}`;
      S.tracks = pr.tracks;
      if (!sameTracks || !Object.keys(S.roles).length) { S.roles = guessRoles(S.tracks); S.trackManual = false; }
      if (!S.trackManual || !S.tracks.some((t) => t.n === S.audioTrack)) S.audioTrack = transcribeTrack(S.tracks, S.roles);
      if (audioOnly() && !video.error) $("remuxBanner").hidden = true;
    } catch (e) { if (seq !== openSeq) return; toast("This file is hard to read (" + errText(e) + "). It may play, but the transcript and clips may not work.", "error"); }
  } else {
    video.removeAttribute("src"); video.load();
    setNotice("Pick the recording to play it and cut clips. Everything else works without it.", `Pick ${S.name || "the recording"}`, () => { S.pendingOpen = S.sid; $("fileIn").click(); });
  }
  if (seq !== openSeq) return;
  S.loaded = true;
  await persistNow();
  await allSessions();
  if (seq !== openSeq) return;
  renderAll();
}
video.addEventListener("loadedmetadata", () => {
  video.playbackRate = +$sel("speed").value || 1;
  if (!S.duration && isFinite(video.duration)) S.duration = video.duration;
  if (!S.res && video.videoWidth) S.res = `${video.videoWidth}×${video.videoHeight}`;
  if (!S.width && video.videoWidth) { S.width = video.videoWidth; S.height = video.videoHeight; }
  if (S.file && !video.videoWidth && !audioOnly()) $("remuxBanner").hidden = false;
  renderFileInfo(); renderRoles(); requestDraw();
});
video.addEventListener("error", () => { if (S.file && video.getAttribute("src")) $("remuxBanner").hidden = false; });
$("addVideoBtn").addEventListener("click", pickVideo);
$("remuxBtn").addEventListener("click", async () => {
  if (S.busy || !S.file) return;
  S.busy = "remux"; S.cancel = { conv: null, cancelled: false }; renderPipeline();
  try {
    const blob = await remuxToMp4(S.file, (p) => ($("remuxPct").textContent = Math.round(p * 100) + "%"), S.cancel);
    const t = video.currentTime;
    if (S.objUrl) URL.revokeObjectURL(S.objUrl);
    S.objUrl = URL.createObjectURL(blob); video.src = S.objUrl;
    $("remuxBanner").hidden = true; toast("It plays now.", "ok");
    video.addEventListener("loadedmetadata", () => { video.currentTime = t; }, { once: true });
  } catch (e) { toast(isCancel(e) ? "Cancelled." : "Couldn't make a playable copy: " + errText(e) + ". Everything else still works.", isCancel(e) ? undefined : "error"); }
  finally { S.busy = null; renderPipeline(); }
});

/* ---- clips ---- */
const TARGETS: Record<ClipTarget, string> = { orig: "Full quality", discord: "Discord, under 19 MB", chan: "4chan, under 4 MB, no sound", socials: "Social media, 3 shapes" };
let clipQueue: Promise<void> = Promise.resolve();
function addClip(start: number, end: number, extra: Partial<ClipItem> = {}) {
  start = clamp(start, 0, S.duration || Infinity); end = clamp(end, 0, S.duration || Infinity);
  if (end - start < 0.5) { toast("That clip would be empty. Move further into the video first.", "error"); return null; }
  const c: ClipItem = { id: rid(), start, end, title: "", status: "ready", target: "orig", ...extra };
  S.clips.push(c); changed("clips"); return c;
}
/** The recording has sound but no picture (e.g. just the audio of a VOD). */
const audioOnly = () => S.tracks.length > 0 && !S.width;
function pickVideo() { S.pendingOpen = S.sid; $("fileIn").click(); }
/** needFile, plus a picture: clips and screenshots can't come from an audio file. */
function needVideo(what: string) {
  if (!needFile(what)) return false;
  if (!audioOnly()) return true;
  toast(`Add the video to ${what}. This is only the audio.`, "error", { label: "Add the video", fn: pickVideo });
  return false;
}
function needFile(what: string) {
  if (S.file) return true;
  toast(`Pick the recording to ${what}.`, "error", { label: "Pick file", fn: () => { S.pendingOpen = S.sid; $("fileIn").click(); } });
  return false;
}
function exportClip(c: ClipItem) {
  if (!needVideo("save clips")) return;
  const sid = S.sid;
  c.status = "saving"; c.error = ""; c.progress = 0; renderClips();
  clipQueue = clipQueue.then(() => doExport(c, sid));
  return clipQueue;
}
async function doExport(c: ClipItem, sid: string | null) {
  if (!sid || S.sid !== sid || !S.file || !S.clips.includes(c)) {
    if (c.status === "saving") c.status = c.file ? "saved" : c.ai ? "suggested" : "ready";
    return;
  }
  const snap = {
    sid, file: S.file, base: S.base, title: S.title, width: S.width || video.videoWidth, height: S.height || video.videoHeight,
    tracks: S.tracks.slice(), roles: { ...S.roles }, clipMode: S.settings.clipMode, clipAudio: S.settings.clipAudio, socialsBg: S.settings.socialsBg,
  };
  const dirName = snap.base || snap.title;
  try {
    const mode = c.audio || snap.clipAudio, known = snap.tracks.length > 0, keep = keepTracks(mode, snap.tracks, snap.roles);
    if (mode === "clean" && known && !keep.length && !S.warnedClean) {
      S.warnedClean = true;
      toast("This clip has no sound, because the game isn't on its own track.");
    }
    const tgt: ClipTarget = c.target || "orig", range = { start: c.start, end: c.end };
    const tick = setInterval(() => { if (S.sid === snap.sid) renderClipProgress(c); }, 300);
    const saved: string[] = [];
    try {
      if (tgt === "orig") {
        const bytes = await cutClip(snap.file, range, known ? keep : null, snap.clipMode === "lossless", (p) => (c.progress = p));
        const mmss = fmt(c.start).replace(/:/g, "-"), len = Math.round(c.end - c.start);
        const suffix = mode === "clean" ? "_clean" : mode === "commentary" ? "_vo" : "";
        const fname = (c.title ? `${slug(c.title)}_${mmss}` : `${safeName(snap.base)}_${mmss}_${len}s`) + suffix + ".mp4";
        await saveOut("clips/" + fname, new Blob([bytes], { type: "video/mp4" }), "video/mp4", true, dirName);
        saved.push(`${fname} (${fmtBytes(bytes.byteLength)})`);
      } else {
        const w = snap.width, h = snap.height;
        if (!w || !h) throw new Error("couldn't read the video size");
        const dur = c.end - c.start;
        const jobs = planClip(dur, w, h, tgt === "socials", snap.socialsBg)
          .filter((j) => (tgt === "discord" ? j.id === "discord" : tgt === "chan" ? j.id === "chan" : !["discord", "chan"].includes(j.id)));
        if (tgt === "chan") for (const wmsg of lengthWarnings(dur, false)) toast(wmsg);
        else if (tgt === "socials" && dur > SOCIALS_MAX_LEN + 1e-6) {
          const msgs = lengthWarnings(dur, true);
          if (msgs.length) toast(msgs[msgs.length - 1]);
        }
        const grad = tgt === "socials" && snap.socialsBg === "gradient" ? gradientFrom(await sampleColors(snap.file, c.start, c.end)) : FALLBACK_GRADIENT;
        const track = encodeTrack(mode, snap.tracks, snap.roles);
        for (const [i, job] of jobs.entries()) {
          const res = await encodeClip(snap.file, job, range, { width: w, height: h }, track, grad, (p) => (c.progress = (i + p) / jobs.length));
          const fname = `${safeName(snap.base)}_${clipFileName(c.start, c.end, job)}`;
          await saveOut("clips/" + fname, new Blob([res.bytes], { type: job.ext === "webm" ? "video/webm" : "video/mp4" }), null, true, dirName);
          saved.push(`${fname} (${fmtBytes(res.bytes.byteLength)}${res.attempts > 1 ? `, ${res.attempts} tries` : ""})`);
        }
      }
    } finally { clearInterval(tick); }
    c.status = "saved"; c.file = saved.join(", ");
    toast("Clip saved: " + saved.join(", "), "ok", hasFs() ? { label: "Show in folder", fn: () => P.desktop!.shell.showItemInFolder(`${projDir(dirName)}/clips`) } : null);
  } catch (e) { c.status = "error"; c.error = errText(e); toast("Clip failed: " + c.error, "error"); }
  if (S.sid === snap.sid) changed("clips");
}
const presetClip = (n: number) => {
  if (!needVideo("cut clips")) return;
  const end = video.currentTime, c = addClip(end - n, end);
  if (c) exportClip(c);
};

/* ============================ playback / timeline ============================ */
const seek = (t: number) => { if (!S.file) return; video.currentTime = clamp(t, 0, S.duration || video.duration || 0); updateTime(); requestDraw(); };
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
function loop() {
  if (!video.paused && !video.ended) {
    const t = video.currentTime || 0;
    $("tNow").textContent = fmt(t);
    updateCurSeg(t);
    if (S.previewEnd != null && t >= S.previewEnd) { S.previewEnd = null; video.pause(); }
    requestDraw();
    requestAnimationFrame(loop);
  } else loopOn = false;
}
video.addEventListener("play", () => { if (!loopOn) { loopOn = true; loop(); } updateTime(); });
video.addEventListener("pause", () => { S.previewEnd = null; updateTime(); requestDraw(); });
video.addEventListener("timeupdate", () => { updateTime(); requestDraw(); });
video.addEventListener("seeked", () => { updateTime(); requestDraw(); });
video.addEventListener("durationchange", () => { if (!S.duration && isFinite(video.duration)) { S.duration = video.duration; renderFileInfo(); } });
function drawTL() {
  raf = 0;
  const c = $<HTMLCanvasElement>("tl"), dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (!w) return;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext("2d"); if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const cs = getComputedStyle(document.documentElement), col = (n: string) => cs.getPropertyValue(n).trim();
  const D = S.duration || video.duration || 0; if (!D) return;
  const X = (t: number) => clamp((t / D) * w, 0, w);
  if (S.inPt != null || S.outPt != null) {
    const x1 = X(S.inPt ?? 0), x2 = X(S.outPt ?? D), a = Math.min(x1, x2), b = Math.max(x1, x2);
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
  const c = $<HTMLCanvasElement>("tl"); let down = false;
  const at = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * (S.duration || video.duration || 0); };
  c.addEventListener("pointerdown", (e) => { down = true; c.setPointerCapture(e.pointerId); seek(at(e)); });
  c.addEventListener("pointermove", (e) => { if (down) seek(at(e)); });
  c.addEventListener("pointerup", () => (down = false));
  c.addEventListener("pointercancel", () => (down = false));
  c.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 1 : 5;
    if (e.key === "ArrowLeft") { seek(video.currentTime - step); e.preventDefault(); e.stopPropagation(); }
    if (e.key === "ArrowRight") { seek(video.currentTime + step); e.preventDefault(); e.stopPropagation(); }
  });
})();
new ResizeObserver(requestDraw).observe($("tl"));

/* ============================ transcription ============================ */
function setProg(frac: number | null, text: string | null) {
  if (frac != null) S.prog = frac;
  if (text) S.status = text;
  renderPipeline(true);
}
function currentTrPlan() {
  const s = S.settings, prov = TP[s.tProv];
  const D = S.duration || video.duration || 0;
  const model = prov.kind === "browser" ? s.bModel : tModel();
  const ranges = prov.kind === "local" ? (D > 0 ? [{ start: 0, end: D }] : []) : chunkRanges(D, prov.chunk);
  return { prov, D, model, ranges };
}
function canResumeCurrentTr(): boolean {
  if (!S.tr || S.tr.complete || !Object.keys(S.tr.done || {}).length) return false;
  const s = S.settings;
  const { prov, D, model, ranges } = currentTrPlan();
  if (!(D > 0)) return false;
  return S.tr.provider === s.tProv && S.tr.model === model && S.tr.track === S.audioTrack && S.tr.chunk === prov.chunk && S.tr.n === ranges.length;
}
/** Why the Transcribe button can't run right now (null = it can). Returns [text, fixLabel, fix]. */
function transcribeBlocker(): [string, string?, (() => void)?] | null {
  const s = S.settings, prov = TP[s.tProv];
  if (!S.file) return ["Pick the recording first.", "Pick file", () => { S.pendingOpen = S.sid; $("fileIn").click(); }];
  if (!S.tracks.length && S.duration) return ["This file has no audio track, so there's nothing to transcribe."];
  if (!tAvailable(s.tProv)) return [ARTIFACT ? "In-browser Whisper isn't available inside Claude. Pick another provider." : "The Whisper command option only works inside the Claude desktop app. Pick another provider.", "Settings", openSettings];
  if (ARTIFACT && !hasFs()) return ["Inside Claude, transcription services need the Claude desktop app with file & command access. You can bring a transcript you already have instead."];
  if (prov.kind === "local" && !hasFs()) return ["The Whisper command needs the Claude desktop app with file & command access."];
  if (!prov.nokey && !prov.keyOptional && !tKey()) {
    const hint = ARTIFACT ? "" : ' Or pick "This computer", which is free and needs no key.';
    return [`Add your ${prov.short} API key in Settings first${prov.keyUrl ? " (there's a link next to the box)" : ""}.${hint}`, "Open Settings", openSettings];
  }
  if (prov.custom && !s.tUrl) return ["Set the endpoint URL for your custom provider in Settings.", "Open Settings", openSettings];
  if (!prov.nomodel && prov.kind !== "browser" && prov.kind !== "local" && !tModel()) return ["Set a transcription model in Settings.", "Open Settings", openSettings];
  return null;
}
/** The one-press way: write the transcript, then hand it to Claude. */
async function makeReview() {
  const sid = S.sid;
  if ((await runTranscribe()) && S.sid === sid && !Object.keys(S.rv.sections).length) await runDraft();
}
/** True when a whole transcript with words in it is ready. */
async function runTranscribe(): Promise<boolean> {
  if (S.busy) return false;
  const block = transcribeBlocker();
  if (block) { toast(block[0], "error"); return false; }
  const s = S.settings;
  const { prov, D, model, ranges } = currentTrPlan();
  if (!D) { toast("This file doesn't say how long it is, so it can't be transcribed. Try making it playable first.", "error"); return false; }
  // Resume: keep finished pieces if nothing that matters changed.
  if (!canResumeCurrentTr()) S.tr = { provider: s.tProv, model, track: S.audioTrack, chunk: prov.chunk, n: ranges.length, done: {}, complete: false };
  const already = Object.keys(S.tr!.done).length;
  if (already) toast(`Carrying on. ${already} of ${ranges.length} parts are done.`);
  S.busy = "transcribe"; S.cancel = { conv: null, cancelled: false }; S.abort = new AbortController();
  S.pipe = { ...S.pipe, extract: "active", transcribe: "idle" }; S.prog = 0;
  renderPipeline();
  let audioDone = 0, inferSec = 0, etaNote = "";
  try {
    for (let i = 0; i < ranges.length; i++) {
      if (S.tr!.done[i]) continue;
      const r = ranges[i], part = ranges.length > 1 ? ` (part ${i + 1} of ${ranges.length})` : "";
      const base = i / ranges.length, span = 1 / ranges.length;
      S.pipe.extract = "active"; S.pipe.transcribe = i ? "active" : "idle";
      const wav = prov.kind === "browser" || (prov.kind === "local" && s.audioFmt !== "ogg");
      const data = await extractAudio(S.file!, S.audioTrack, wav ? "wav" : "ogg", ranges.length > 1 ? r : null,
        (p) => setProg(base + span * 0.25 * p, `Extracting audio${part}… ${Math.round(p * 100)}%${etaNote}`), S.cancel);
      S.pipe.extract = "done"; S.pipe.transcribe = "active";
      const pc: ChunkBlob = { blob: new Blob([data as unknown as BlobPart], { type: wav ? "audio/wav" : "audio/ogg" }), offset: r.start, dur: r.end - r.start };
      setProg(base + span * 0.3, `Transcribing with ${prov.short}${part}…${etaNote}`);
      let segs: Seg[];
      if (prov.kind === "browser") {
        const partStart = performance.now();
        let inferStart = 0;
        const lw = await loadWhisper();
        segs = await lw.transcribeInBrowser(data, s.bModel, s.tLang, r.start, (msg, f) => {
          if (f == null && !inferStart && msg.startsWith("Transcribing")) inferStart = performance.now();
          setProg(f != null ? base + span * (0.3 + 0.3 * f) : null, msg + part + etaNote);
        });
        inferSec += (performance.now() - (inferStart || partStart)) / 1000;
        audioDone += pc.dur;
        const rate = audioDone / Math.max(0.5, inferSec);
        const left = ranges.slice(i + 1).reduce((a, x) => a + x.end - x.start, 0) / Math.max(0.01, rate);
        if (i + 1 < ranges.length) {
          etaNote = ` · ${rate.toFixed(1)}× real time, ~${Math.max(1, Math.ceil(left / 60))} min left`;
          setProg(null, `Part ${i + 1} done${etaNote}`);
        }
      } else if (prov.kind === "openai") segs = await tOpenAIKind(prov, pc);
      else if (prov.kind === "deepgram") segs = await tDeepgram(pc);
      else if (prov.kind === "assembly") segs = await tAssembly(pc);
      else if (prov.kind === "eleven") segs = await tEleven(pc);
      else segs = await tLocalCmd(pc.blob);
      if (S.cancel.cancelled) throw new Error("Cancelled");
      S.tr!.done[i] = segs;
      S.segments = Object.keys(S.tr!.done).sort((a, b) => +a - +b).flatMap((k) => S.tr!.done[+k]);
      changed("segments");
      await persistNow();
      setProg(base + span, null);
    }
    S.tr!.complete = true; S.fixes = [];
    S.segments = Object.keys(S.tr!.done).sort((a, b) => +a - +b).flatMap((k) => S.tr!.done[+k]).sort((a, b) => a.s - b.s);
    S.pipe.transcribe = "done";
    setProg(1, S.segments.length ? `Transcribed: ${S.segments.length} lines.` : "Transcribed, but no speech was found. Is the right audio track selected?");
    if (!S.segments.length) toast("No speech found. Pick the track with your voice under Options, then try again.", "error");
    changed("segments");
    if (hasFs()) { try { await writeOut("transcript.srt", toSRT(S.segments)); } catch {} }
    setTab("T");
    return S.segments.length > 0;
  } catch (e) {
    const cancelled = isCancel(e);
    for (const k of ["extract", "transcribe"] as const) if (S.pipe[k] === "active") S.pipe[k] = cancelled ? "idle" : "error";
    const done = Object.keys(S.tr?.done || {}).length;
    setProg(null, cancelled ? `Cancelled.${done ? ` ${done} parts are kept. Press Continue to finish.` : ""}` : "Failed: " + errText(e).split("\n")[0]);
    if (!cancelled) toast(errText(e) + (done ? ` ${done} parts are kept. Press Continue to finish.` : ""), "error");
  } finally {
    S.busy = null; S.abort = null;
    await persistNow();
    renderPipeline(); void checkModels();
  }
  return false;
}
async function cancelBusy() {
  S.cancel.cancelled = true;
  try { S.cancel.conv?.cancel(); } catch {}
  try { S.proc?.kill(); } catch {}
  try { S.abort?.abort(); } catch {}
  if (!ARTIFACT && (S.busy === "transcribe" || S.busy === "download")) { try { (await loadWhisper()).killWhisper(); } catch {} }
}

/* ============================ the exegesis (AI draft) ============================ */
function draftBlocker(): [string, string?, (() => void)?] | null {
  const rp = S.settings.rProv, prov = RP[rp];
  if (!S.segments.length && !S.markers.length && !S.points.points.length) return ["This needs a transcript first."];
  if (rp === "chat") return null;
  const byHand = ["Copy and paste instead", openChat] as [string, () => void];
  if (rp === "account") {
    if (!ARTIFACT || !P.sample) return ["Your Claude account only works inside Claude.", ...byHand];
    if (S.sampleDenied) return ["This page isn't allowed to use your Claude account.", ...byHand];
    return null;
  }
  if (ARTIFACT && !hasFs()) return ["That service doesn't work inside Claude in a browser.", ...byHand];
  if (!rModel()) return ["Set a model for this review AI in Settings.", "Open Settings", openSettings];
  if (prov.kind === "oai" && !rBase()) return ["Set the base URL for this review AI in Settings.", "Open Settings", openSettings];
  if (!prov.nokey && !prov.keyOptional && !rKey()) return [`Add your ${prov.label.split(" (")[0]} API key in Settings.${rp === "gemini" ? " Gemini has a free tier: get a key at aistudio.google.com/apikey." : ""}`, "Open Settings", openSettings];
  return null;
}
async function viaAccount(prompt: string) {
  let tier = "default";
  try { const lim = await P.sample!.limits(); if (lim?.modelTiers?.includes("complex")) tier = "complex"; } catch {}
  const ask = (input: Parameters<ClaudeSample>[0], sofar: number) => P.sample!(input, { signal: S.abort?.signal, modelTier: tier, cache: false, onText: ({ text }) => setProg(null, `Writing the review… ${(sofar + text.length).toLocaleString()} characters so far`) });
  let r = await ask(prompt, 0), all = r.text;
  // A long stream can need a longer answer than Claude gives in one go. Ask for the rest, at most twice.
  for (let n = 0; r.truncated && n < 2; n++) {
    r = await ask([{ role: "user", content: prompt }, { role: "assistant", content: all.trimEnd() }, { role: "user", content: "Your answer was cut off. Continue from the exact character where it stopped. Do not repeat anything, do not start a new code block, and add no comment." }], all.length);
    all = all.trimEnd() + r.text.replace(/^\s*```(?:json)?[ \t]*\n?/, "");
  }
  if (r.truncated) throw new Error("Claude's answer was too long to finish. Set Length to Short under Options, then try again.");
  return all;
}
async function viaApi(prompt: string) {
  const p = RP[S.settings.rProv];
  if (p.kind === "anthropic") {
    const headers: Record<string, string> = { "x-api-key": rKey(), "anthropic-version": "2023-06-01" };
    if (!useCurl()) headers["anthropic-dangerous-direct-browser-access"] = "true";
    const r = okOrThrow(await http({ url: "https://api.anthropic.com/v1/messages", headers, json: { model: rModel(), max_tokens: 8000, messages: [{ role: "user", content: prompt }] } }));
    return ((parseJson(r, "Anthropic").content || []) as { text?: string }[]).map((b) => b.text || "").join("");
  }
  const headers: Record<string, string> = rKey() ? { Authorization: "Bearer " + rKey() } : {};
  const r = okOrThrow(await http({ url: rBase() + "/chat/completions", headers, json: { model: rModel(), messages: [{ role: "user", content: prompt }] } }));
  const c = parseJson(r, p.label).choices?.[0]?.message?.content;
  if (!c) throw new Error("The AI sent back an empty answer. Try again, or try another model.");
  return typeof c === "string" ? c : (c as { text?: string }[]).map((x) => x.text || "").join("");
}
const fillInput = () => ({ title: S.title, mode: S.mode, style: S.settings.style, length: S.settings.length, notes: S.notes, who_for: S.rv.who_for, segments: S.segments, markers: S.markers, points: S.points.points });
/** Put an AI's answer into the project: sections, points in their buckets, clips, chapters and misheard words. */
function applyFill(raw: string) {
  const res = parseExegesis(raw, exegesisBuckets(S.mode, S.points.points), S.duration || Infinity, S.segments, bucketsFor(S.mode).map((b) => b.id));
  if (!Object.keys(res.sections).length && !res.points.length) throw new Error("That answer had nothing for this review. Try again.");
  const again = Object.keys(S.rv.sections).length > 0, sid = S.sid;
  const was = structuredClone({ rv: S.rv, points: S.points, chapters: S.chapters, fixes: S.fixes, title: S.title }), wasGame = S.segments.map((g) => g.game), wasClips = [...S.clips];
  const { filled, kept } = applyDraft(S.rv, res.sections);
  const file = S.base.replace(/[_]+/g, " ");
  if (res.head.title && (!S.title.trim() || S.title === file || S.title === S.base)) { S.title = res.head.title; S.rv.ai_head = true; }
  if (res.head.verdict && (S.rv.ai_head || !S.rv.verdict.trim())) { S.rv.verdict = res.head.verdict; S.rv.ai_head = true; }
  if (res.head.who_for && (S.rv.ai_head || !S.rv.who_for.trim())) { S.rv.who_for = res.head.who_for; S.rv.ai_head = true; }
  const sorted = applyAiPoints(S.points, res.points);
  if (res.chapters.length) S.chapters = res.chapters;
  if (res.clips.length) {
    S.clips = S.clips.filter((c) => !(c.ai && c.status === "suggested"));
    for (const c of res.clips) S.clips.push({ id: rid(), start: c.start, end: c.end, title: c.title, why: c.why, status: "suggested", ai: true, target: "orig" });
  }
  S.fixes = res.fixes;
  if (res.game) { const own = new Set(res.game); S.segments.forEach((g, i) => { if (own.has(i)) g.game = true; else delete g.game; }); }
  S.pipe.draft = "done"; setProg(1, "Your review is filled in."); setTab("R");
  const msg = `Wrote ${filled.length} sections from ${sorted} ${sorted === 1 ? "moment" : "moments"}.${kept.length ? ` Kept ${kept.length} you edited.` : ""}`;
  if (again) undoToast(msg, () => { if (S.sid !== sid) return; S.rv = was.rv; Object.assign(S, { points: was.points, chapters: was.chapters, fixes: was.fixes, title: was.title, clips: wasClips }); S.segments.forEach((g, i) => { if (wasGame[i]) g.game = true; else delete g.game; }); renderAll(); schedulePersist(); });
  else toast(msg, "ok");
  renderFileInfo();
  changed("segments", "review", "points", "clips", "markers");
}

/* ---- the no-key way: copy the request into any AI chat, paste the answer back ---- */
function openChat() {
  const { warn } = exegesisPrompt(fillInput());
  $("chatWarn").hidden = !warn; $("chatWarn").textContent = warn;
  $("chatErr").hidden = true;
  $("chat").hidden = false; $("chatCopy").focus();
}
const closeChat = () => { $("chat").hidden = true; };
function chatFill(quiet: boolean) {
  const box = $("chatIn") as HTMLTextAreaElement;
  try { applyFill(box.value); } catch (e) {
    if (quiet && box.value.trim().length < 40) return;
    $("chatErr").hidden = false;
    $("chatErr").textContent = /JSON|sections/.test(errText(e)) ? "That isn't the whole answer. Copy all of it, from the first { to the last }, and paste it again." : errText(e);
    return;
  }
  box.value = ""; $btn("chatFill").disabled = true; $("chatErr").hidden = true; closeChat();
}
$("chatCopy").addEventListener("click", async () => { await copyText(exegesisPrompt(fillInput()).prompt); window.open("https://claude.ai/new", "_blank", "noopener"); });
$("chatCopyOnly").addEventListener("click", () => copyText(exegesisPrompt(fillInput()).prompt));
$("chatIn").addEventListener("input", (e) => { $btn("chatFill").disabled = !(e.target as HTMLTextAreaElement).value.trim(); $("chatErr").hidden = true; });
$("chatIn").addEventListener("paste", () => setTimeout(() => chatFill(true), 0));
$("chatFill").addEventListener("click", () => chatFill(false));
$("chatClose").addEventListener("click", closeChat);
$("chatKeys").addEventListener("click", () => { closeChat(); openSettings(); $("sRProv").focus(); });
$("chat").addEventListener("pointerdown", (e) => { if (e.target === $("chat")) closeChat(); });

/* ---- misheard words ---- */
function applyFixes(list: readonly Fix[]) {
  const segs = S.segments.map((g) => g.t), quotes = S.points.points.map((p) => [p, p.quote] as const), was = S.fixes;
  for (const f of list) {
    for (const i of fixLines(S.segments, f)) S.segments[i].t = fixText(S.segments[i].t, f);
    for (const p of S.points.points) p.quote = fixText(p.quote, f);
  }
  S.fixes = S.fixes.filter((f) => !list.includes(f));
  changed("segments", "points");
  const sameSegs = S.segments;
  undoToast(list.length === 1 ? `Changed "${list[0].heard}" to "${list[0].meant}".` : `Fixed ${list.length} misheard words.`, () => {
    if (S.segments !== sameSegs) return;
    segs.forEach((t, i) => (S.segments[i].t = t)); for (const [p, q] of quotes) p.quote = q;
    S.fixes = was; changed("segments", "points");
  });
}
function renderFixes() {
  const box = $("fixBox"), live = S.fixes.map((f, i) => ({ f, i, at: fixLines(S.segments, f) })).filter((x) => x.at.length);
  box.hidden = !live.length; box.textContent = "";
  if (!live.length) return;
  box.append(
    el("div", { class: "row" }, el("b", { text: live.length === 1 ? "1 word may be misheard" : `${live.length} words may be misheard` }), el("div", { class: "grow" }),
      el("button", { class: "btn sm primary", type: "button", "data-fix": "all", text: "Fix all" })),
    el("div", { class: "fix-list" }, live.map(({ f, i, at }) => el("div", { class: "fix" },
      el("button", { class: "tc", type: "button", "data-seek": S.segments[at[0]].s, title: S.segments[at[0]].t, text: fmt(S.segments[at[0]].s) }),
      el("span", { class: "fix-words" }, el("s", { text: f.heard }), " → ", el("b", { text: f.meant }), at.length > 1 ? el("span", { class: "muted small", text: ` ${at.length} places` }) : null),
      el("button", { class: "btn sm", type: "button", "data-fix": i, text: "Fix", "aria-label": `Change ${f.heard} to ${f.meant}` }),
      el("button", { class: "btn sm", type: "button", "data-leave": i, text: "Leave", "aria-label": `Leave ${f.heard} as it is` })))));
}
$("fixBox").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>("button"); if (!b) return;
  if (b.dataset.seek) seek(+b.dataset.seek);
  else if (b.dataset.fix === "all") applyFixes(S.fixes.filter((f) => fixLines(S.segments, f).length));
  else if (b.dataset.fix) applyFixes([S.fixes[+b.dataset.fix]]);
  else if (b.dataset.leave) { S.fixes = S.fixes.filter((_, i) => i !== +b.dataset.leave!); changed("segments"); }
});

async function runDraft() {
  if (S.busy) return;
  const block = draftBlocker();
  if (block) { toast(block[0], "error"); return; }
  const rp = S.settings.rProv, prov = RP[rp];
  if (rp === "chat") return openChat();
  S.busy = "draft"; S.cancel = { conv: null, cancelled: false }; S.abort = new AbortController();
  S.pipe.draft = "active"; setTab("R");
  const started = performance.now();
  const tick = setInterval(() => { if (rp !== "account") setProg(null, `Waiting for ${prov.label.split(" (")[0]}… ${Math.round((performance.now() - started) / 1000)}s`); }, 1000);
  setProg(null, "Reading your commentary…");
  try {
    let max = 240000;
    if (rp === "account") { try { max = Math.floor(((await P.sample!.limits()).maxPromptBytes || max) * 0.9); } catch {} }
    const { prompt, warn } = exegesisPrompt(fillInput(), max);
    if (warn) toast(warn, "error");
    const raw = rp === "account" ? await viaAccount(prompt) : await viaApi(prompt);
    applyFill(raw);
  } catch (e) {
    if (isCancel(e)) { S.pipe.draft = "idle"; setProg(null, "Cancelled."); toast("Cancelled."); }
    else {
      const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
      if (code === "not_granted") { S.sampleDenied = true; renderSettingsFields(); }
      const errObj = code === "rate_limited" ? new Error("You've hit your Claude usage limit for now. Try again later, or pick another review AI in Settings.") : e;
      S.pipe.draft = "error"; setProg(null, "Failed: " + errText(errObj).split("\n")[0]);
      toast(errText(errObj), "error");
    }
  } finally { clearInterval(tick); S.busy = null; S.abort = null; renderPipeline(); renderReview(); schedulePersist(); }
}

/* ============================ rendering ============================ */
type ChangePart = "segments" | "clips" | "markers" | "review" | "points";
let _pending = new Set<ChangePart>(), _rt = 0;
function changed(...parts: ChangePart[]) {
  parts.forEach((p) => _pending.add(p)); schedulePersist();
  if (!_rt) _rt = requestAnimationFrame(() => {
    _rt = 0; const p = _pending; _pending = new Set();
    if (p.has("segments")) { renderTranscript(); renderFixes(); }
    if (p.has("clips")) { renderClips(); renderClipbar(); }
    if (p.has("markers") || p.has("review")) renderMarkers();
    if (p.has("review") || p.has("points")) renderReview();
    if (p.has("points")) renderTranscript();
    renderCounts(); renderPipeline(); requestDraw();
  });
}
function renderAll() {
  renderMode(); renderFileInfo(); renderClipbar(); renderPipeline(); renderTracks(); renderRoles(); renderPinTo();
  renderTranscript(); renderFixes(); renderReview(); renderClips(); renderMarkers(); renderCounts(); renderTabs(); renderHw(); updateTime(); requestDraw();
  renderLibBadge(); renderRecent();
}
function renderFileInfo() {
  $("fName").textContent = S.title && S.name && S.title !== S.base ? `${S.title} (${S.name})` : S.name || S.title; $("fName").title = S.name;
  $("fMeta").textContent = [S.duration ? fmt(S.duration) : "", S.res, S.size ? (S.size / 1048576).toFixed(0) + " MB" : "", S.file ? "" : "not loaded"].filter(Boolean).join(", ");
  $("tTot").textContent = fmt(S.duration);
  const audio = audioOnly();
  $("main").classList.toggle("audio-only", audio);
  $("main").classList.toggle("no-media", !S.file);
  $("audioNote").hidden = !audio;
}
/** Free choices first; everything that needs a key sits in its own group. */
function fillTProv(sel: HTMLSelectElement) {
  if (sel.options.length) return;
  const opt = ([k, v]: [string, (typeof TP)[string]]) => el("option", { value: k, text: v.nokey ? v.label : `${v.label} (${v.price})` });
  const all = Object.entries(TP).filter(([k]) => tAvailable(k));
  sel.append(...all.filter(([, v]) => v.nokey).map(opt), el("optgroup", { label: "Online, needs an API key" }, all.filter(([, v]) => !v.nokey).map(opt)));
}
function fillRProv(sel: HTMLSelectElement) {
  if (sel.options.length) return;
  const opt = ([k, v]: [string, (typeof RP)[string]]) => el("option", { value: k, text: v.label });
  const all = Object.entries(RP).filter(([k]) => ARTIFACT || k !== "account");
  const free = all.filter(([, v]) => v.kind === "account" || v.kind === "chat"), local = all.filter(([, v]) => v.nokey && v.kind === "oai");
  sel.append(...free.map(opt), el("optgroup", { label: "In one press, needs an API key" }, all.filter((x) => !free.includes(x) && !local.includes(x)).map(opt)), el("optgroup", { label: "Runs on this computer" }, local.map(opt)));
}
function renderTracks() {
  const sel = $sel("audioTrack"); sel.textContent = "";
  if (!S.tracks.length) sel.append(el("option", { value: "", text: S.file ? "No audio tracks found" : "Load the recording to list tracks" }));
  for (const t of S.tracks) sel.append(el("option", { value: t.n, text: `Track ${t.n}${t.name ? ", " + t.name : ""}: ${ROLES[S.roles[t.n]] || "unknown"}` }));
  sel.value = String(S.audioTrack);
  const q = $sel("qProv");
  fillTProv(q);
  q.value = S.settings.tProv;
}
function renderRoles() {
  const box = $("roleList"); box.textContent = "";
  $("tracksPanel").hidden = !S.tracks.length;
  for (const t of S.tracks) {
    const sel = el("select", { id: "role-" + t.n, "data-n": t.n, "aria-label": `Role for track ${t.n}` }, Object.entries(ROLES).map(([k, v]) => el("option", { value: k, text: v }))) as HTMLSelectElement;
    sel.value = S.roles[t.n] || "mixed";
    box.append(el("div", { class: "trk" }, el("span", { text: `Track ${t.n}${t.name ? ", " + t.name : ""}` }), sel));
  }
  const supported = !!video.audioTracks && video.audioTracks.length > 1 && S.tracks.length > 1;
  const roles = [...new Set(S.tracks.map((t) => S.roles[t.n]).filter((r): r is Role => !!r && r !== "ignore"))];
  const listen = $sel("listen");
  listen.hidden = $("listenLbl").hidden = !(supported && roles.length > 1);
  for (const o of listen.options) o.hidden = o.disabled = !roles.includes(o.value as Role);
  if (!listen.hidden && !roles.includes(listen.value as Role)) listen.value = roles[0];
}
$("roleList").addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLSelectElement)) return;
  const n = +(e.target.dataset.n || 0); if (!n) return;
  S.roles[n] = e.target.value as Role;
  if (!S.trackManual) S.audioTrack = transcribeTrack(S.tracks, S.roles);
  renderTracks(); renderRoles(); renderClips(); renderPipeline(); schedulePersist();
});
$("obsBtn").addEventListener("click", () => { const h = !$("obsPop").hidden; $("obsPop").hidden = h; $("obsBtn").setAttribute("aria-expanded", String(!h)); });
// Inside Claude, files beside the page can't be .zip, so link to the profile in the repo instead.
const OBS_GITHUB = "https://github.com/OmegaRamyun/review-app/tree/main/obs-profile";
function patchObsLink(a: HTMLAnchorElement, artifactText: string) {
  if (!ARTIFACT) return;
  a.removeAttribute("download");
  a.href = OBS_GITHUB;
  a.target = "_blank"; a.rel = "noopener";
  a.textContent = artifactText;
}
patchObsLink($<HTMLAnchorElement>("obsZip"), "Get the ready-made OBS profile on GitHub");
patchObsLink($<HTMLAnchorElement>("obsZipFront"), "OBS profile on GitHub");
$("listen").addEventListener("change", () => {
  const at = video.audioTracks; if (!at) return;
  const val = $sel("listen").value;
  for (let i = 0; i < at.length; i++) at[i].enabled = !!S.tracks[i] && S.roles[S.tracks[i].n] === val;
});
function renderPipeline(light?: boolean) {
  if (S.busy) document.body.dataset.busy = S.busy; else delete document.body.dataset.busy;
  $("barFill").style.width = (S.busy && S.prog != null ? Math.round(S.prog * 100) : 0) + "%";
  $("statusTxt").textContent = S.status;
  $("gBar").hidden = !S.busy;
  $("statusTxt").hidden = !S.busy && !/^(Failed|Cancelled)/.test(S.status);
  if (light) return;
  renderGuide();
  $btn("remuxBtn").disabled = !!S.busy;
  renderReviewButtons();
}
/** Which of the three steps the project is at. */
function guideStep(): 1 | 2 | 3 {
  if (S.busy === "transcribe" || S.busy === "download") return 1;
  if (S.busy === "draft") return 2;
  if (!S.segments.length || canResumeCurrentTr()) return 1;
  return Object.keys(S.rv.sections).length || S.points.points.some((p) => p.ai) ? 3 : 2;
}
function renderGuide() {
  const step = guideStep(), s = S.settings, prov = TP[s.tProv], here = prov.kind === "browser" && !ARTIFACT;
  document.querySelectorAll<HTMLElement>("#steps li").forEach((li) => { const n = +(li.dataset.s || 0); li.className = n < step ? "done" : n === step ? "active" : ""; });
  const partial = canResumeCurrentTr();
  const left = leftToCheck(), heard = S.fixes.filter((f) => fixLines(S.segments, f).length).length;
  const auto = s.rProv !== "chat" && s.rProv !== "account" && s.rProv !== "anthropic";
  $("main").dataset.step = String(step);
  $("gTitle").textContent = step === 1 ? (S.busy ? "Writing the transcript" : "Let Claude write the first draft") : step === 2 ? (S.busy ? "Writing your review" : auto ? "Fill your review" : "Hand it to Claude") : left ? "Now make it yours" : "Ready to share";
  $("gText").textContent = step === 1
    ? (S.busy ? "You can keep watching while this runs." : here ? `First your talking becomes text, free on this computer. ${etaText()}` : `First your talking becomes text with ${prov.short} (${prov.price}).`)
    : step === 2 ? "Claude writes each section from what you said, with times and quotes, and suggests clips."
    : [left ? "Read each section, change what you like, then press Looks right." : "Everything is checked.", heard ? `${heard} ${heard === 1 ? "word" : "words"} may be misheard.` : ""].filter(Boolean).join(" ");
  $("gQual").hidden = step !== 1 || !here || !!S.busy;
  const gm = $sel("gModel");
  if (!gm.options.length) for (const m of BROWSER_MODELS) gm.append(el("option", { value: m.id, text: m.label }));
  gm.value = s.bModel;
  const got = P.models?.has(s.bModel);
  $("gModelState").textContent = got ? "✓ Downloaded" : ""; $("gDownload").hidden = got !== false;
  const tb = S.busy ? null : transcribeBlocker(), db = S.busy ? null : draftBlocker();
  $("goBtn").hidden = step !== 1; $btn("goBtn").disabled = !!S.busy || !!tb;
  $btn("goBtn").textContent = partial ? "Continue" : "Make my review";
  $("trImport2").hidden = step !== 1 || !!S.busy;
  $("fillBtn").hidden = step !== 2; $btn("fillBtn").disabled = !!S.busy || !!db;
  $("checkBtn").hidden = step !== 3; $("checkBtn").textContent = left ? "Check my review" : "Share my review";
  $("fixBtn").hidden = step !== 3 || !heard;
  $("againBtn").hidden = step !== 3; $btn("againBtn").disabled = !!db;
  $btn("cancelBtn").hidden = !S.busy;
  $("redoBtn").hidden = !S.segments.length || partial; $btn("redoBtn").disabled = !!S.busy || !!tb;
  const block = step === 1 ? tb : db;
  why($("whyNot"), block?.[0], block?.[1], block?.[2]);
}
/** One line on how long the free transcript takes here. */
function etaText() {
  const D = S.duration, gpu = P.webgpu;
  if (!D || gpu == null) return "";
  const [lo, hi] = browserEta(D, S.settings.bModel, gpu), min = (t: number) => Math.max(1, Math.round(t / 60));
  return `${min(lo) === min(hi) ? `About ${min(hi)}` : `Roughly ${min(lo)} to ${min(hi)}`} minutes${gpu ? "." : ". Chrome or Edge with a graphics card is faster."}`;
}
const renderHw = () => renderGuide();
/** Which Whisper models are already in the browser's storage. */
async function checkModels() {
  if (ARTIFACT) return;
  try {
    const lw = await loadWhisper(), got = new Set<string>();
    for (const m of BROWSER_MODELS) if (await lw.hasModel(m.id)) got.add(m.id);
    P.models = got;
  } catch { P.models = new Set(); }
  renderGuide();
}
async function downloadModel() {
  if (S.busy) return;
  S.busy = "download"; S.prog = 0; S.cancel = { conv: null, cancelled: false }; setProg(0, "Starting the download…"); renderPipeline();
  try {
    await (await loadWhisper()).preloadWhisper(S.settings.bModel, (msg, f) => setProg(f, msg));
    S.status = "Ready."; toast("Downloaded. You only need to do this once.", "ok");
  } catch (e) { S.status = isCancel(e) ? "Cancelled." : "Failed: " + errText(e).split("\n")[0]; if (!isCancel(e)) toast(errText(e), "error"); }
  finally { S.busy = null; renderPipeline(); void checkModels(); }
}
$("gDownload").addEventListener("click", downloadModel);
$("gModel").addEventListener("change", (e) => { S.settings.bModel = (e.target as HTMLSelectElement).value; saveSettings(); renderSettingsFields(); renderGuide(); });
$("fillBtn").addEventListener("click", () => runDraft());
$("againBtn").addEventListener("click", () => runDraft());
$("redoBtn").addEventListener("click", () => runTranscribe());
const showPanel = (t: TabId, id: string) => { setTab(t); $(id).scrollIntoView({ block: "start", behavior: "smooth" }); };
$("checkBtn").addEventListener("click", () => showPanel("R", leftToCheck() ? "right" : "exportCard"));
$("fixBtn").addEventListener("click", () => showPanel("T", "right"));
/** Sound choices only mean something when the game has its own track. */
const hasGameTrack = () => Object.values(S.roles).includes("game");
function renderClipbar() {
  const bar = $("clipbar"); bar.textContent = "";
  S.settings.presets.forEach((n, i) => bar.append(el("button", { class: "btn", type: "button", "data-i": i, text: `Last ${n} seconds`, "aria-keyshortcuts": String(i + 1) }, " ", el("kbd", { text: i + 1 }))));
  $("rangeTxt").textContent = S.inPt == null && S.outPt == null ? "" : `${S.inPt == null ? "start" : fmt(S.inPt)} to ${S.outPt == null ? "end" : fmt(S.outPt)}`;
  $("audioSegRow").hidden = !hasGameTrack();
  document.querySelectorAll<HTMLElement>("#audioSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === S.settings.clipAudio)));
  $("clipDest").textContent = hasFs() ? "Saves to " + projDir() + "/clips" : dirHandle && !ARTIFACT ? `Saves into ${dirHandle.name}/` : "";
}
$("audioSeg").addEventListener("click", (e) => { const b = (e.target as Element).closest<HTMLElement>("button[data-m]"); if (!b) return; S.settings.clipAudio = b.dataset.m as ClipAudio; saveSettings(); renderClipbar(); renderClips(); });
$("clipbar").addEventListener("click", (e) => { const b = (e.target as Element).closest<HTMLElement>("button[data-i]"); if (b) presetClip(S.settings.presets[+(b.dataset.i || 0)]); });
function setTab(t: TabId) { S.tab = t; renderTabs(); growAll(); }
function renderTabs() {
  for (const k of ["R", "C", "T", "M"] as const) { $("tab" + k).setAttribute("aria-selected", String(S.tab === k)); $("p" + k).hidden = S.tab !== k; }
}
function renderCounts() {
  $("nT").textContent = S.segments.length ? String(S.segments.length) : "";
  $("nC").textContent = S.clips.length ? String(S.clips.length) : "";
  const mkCount = S.markers.length + S.chapters.length;
  $("nM").textContent = mkCount ? String(mkCount) : "";
  const d = leftToCheck();
  $("nR").textContent = d ? `${d} left` : "";
}

/* ---- bucket pickers ---- */
function bucketOptions(sel: HTMLSelectElement, value: string) {
  sel.textContent = "";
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
function renderPinTo() { bucketOptions($sel("pinTo"), pinBucket()); }
$("pinTo").addEventListener("change", (e) => { S.settings.pinBucket = (e.target as HTMLSelectElement).value; saveSettings(); });

/* ---- transcript ---- */
let segEls: HTMLDivElement[] = [], curSeg = -1, lastScroll = 0;
let hideGame = false;
function renderTranscript() {
  const list = $("segList"); list.textContent = ""; segEls = []; curSeg = -1;
  if (!S.segments.length && S.busy === "transcribe") { list.append(skeleton(6)); return; }
  if (!S.segments.length) { list.append(el("div", { class: "emptynote", text: "No transcript yet." })); return; }
  const q = $in("trSearch").value.trim().toLowerCase(), frag = document.createDocumentFragment();
  const pinned = new Set(S.points.points.map((p) => p.time));
  const games = S.segments.filter(isGameLine).length;
  if (!games) hideGame = false;
  $("gameRow").hidden = !games;
  $("gameTxt").textContent = `${games} ${games === 1 ? "line is" : "lines are"} the game's words, not yours.`;
  $("gameHide").textContent = hideGame ? "Show them" : "Hide them";
  S.segments.forEach((g, i) => {
    const game = isGameLine(g);
    if (game && hideGame) return;
    if (q && !g.t.toLowerCase().includes(q)) return;
    const row = el("div", { class: "seg" + (game ? " game" : "") + (pinned.has(g.s) ? " pinned" : ""), "data-i": i, tabindex: -1 },
      el("button", { class: "tc", type: "button", "data-act": "seek", text: fmt(g.s), title: "Jump to this moment" }),
      el("span", { class: "tx", text: g.t, title: "Double-click to edit" }),
      el("span", { class: "acts" },
        el("button", { class: "btn sm", type: "button", "data-act": "pin", text: "Add", title: "Add to the review" }),
        el("button", { class: "btn sm", type: "button", "data-act": "clip", text: "Clip", title: "Save as a clip" }),
        el("button", { class: "btn sm", type: "button", "data-act": "whose", text: game ? "My words" : "Game text", title: game ? "You said this yourself" : "You were reading the game aloud, or the game said it" })));
    segEls[i] = row; frag.append(row);
  });
  list.append(frag); updateCurSeg(video.currentTime || 0, true);
}
function updateCurSeg(t: number, force?: boolean) {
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
  const b = (e.target as Element).closest<HTMLElement>("button[data-act]"); if (!b) return;
  const segEl = b.closest<HTMLElement>(".seg"); if (!segEl) return;
  const i = +(segEl.dataset.i || 0), g = S.segments[i];
  if (!g) return;
  if (b.dataset.act === "seek") seek(g.s);
  else if (b.dataset.act === "pin") pinPoint(g.s, g.t);
  else if (b.dataset.act === "whose") {
    g.mark = isGameLine(g) ? "me" : "game";
    const list = $("segList"), top = list.scrollTop;
    changed("segments", "review"); requestAnimationFrame(() => requestAnimationFrame(() => (list.scrollTop = top)));
  }
  else if (b.dataset.act === "clip") {
    if (!needVideo("cut clips")) return;
    const st = Math.max(0, g.s - 2), c = addClip(st, Math.min(S.duration || Infinity, st + S.settings.presets[1]));
    if (c) exportClip(c);
  }
});
$("segList").addEventListener("dblclick", (e) => {
  const tx = (e.target as Element).closest<HTMLElement>(".tx"); if (!tx) return;
  tx.contentEditable = "true"; tx.focus();
  const r = document.createRange(); r.selectNodeContents(tx); const sel = getSelection(); if (sel) { sel.removeAllRanges(); sel.addRange(r); }
});
$("segList").addEventListener("keydown", (e) => {
  const tx = (e.target as Element).closest<HTMLElement>(".tx[contenteditable=true]"); if (!tx) return;
  if (e.key === "Enter") { e.preventDefault(); tx.blur(); }
  if (e.key === "Escape") { const segEl = tx.closest<HTMLElement>(".seg"); if (segEl) tx.textContent = S.segments[+(segEl.dataset.i || 0)]?.t || ""; tx.blur(); }
});
$("segList").addEventListener("focusout", (e) => {
  const tx = (e.target as Element).closest<HTMLElement>(".tx[contenteditable=true]"); if (!tx) return;
  tx.contentEditable = "false";
  const segEl = tx.closest<HTMLElement>(".seg"); if (!segEl) return;
  const g = S.segments[+(segEl.dataset.i || 0)]; if (!g) return;
  const v = (tx.textContent || "").replace(/\s+/g, " ").trim();
  if (v && v !== g.t) { g.t = v; changed(); } else tx.textContent = g.t;
});
$("trSearch").addEventListener("input", renderTranscript);
$("gameHide").addEventListener("click", () => { hideGame = !hideGame; renderTranscript(); });
const pickSubs = () => $("trFile").click();
$("trImport").addEventListener("click", pickSubs);
$("trImport2").addEventListener("click", pickSubs);
$("trFile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0]; input.value = ""; if (f) await importTranscript(f);
});
async function importTranscript(f: File) {
  try {
    const segs = parseTranscriptFile(await f.text(), f.name, S.duration);
    if (!segs.length) throw new Error("no text found in that file");
    S.segments = segs; S.tr = null; S.fixes = [];
    if (!S.duration) S.duration = segs[segs.length - 1].e; S.pipe.transcribe = "done"; S.status = `Imported ${segs.length} lines.`;
    changed("segments"); renderFileInfo(); setTab("T");
    // Copy and paste costs nothing, so go straight to it. A paid service waits for a press.
    if (S.settings.rProv === "chat" && !Object.keys(S.rv.sections).length) openChat(); else toast(`Transcript ready: ${segs.length} lines.`, "ok");
  } catch (err) { toast("Import failed: " + errText(err) + ". Use an .srt, .vtt, .txt or Deepgram .json file.", "error"); }
}
$("trSrt").addEventListener("click", () => (S.segments.length ? saveOut("transcript.srt", toSRT(S.segments), "application/x-subrip") : toast("No transcript to export yet.", "error")));
$("trCopy").addEventListener("click", () => (S.segments.length ? copyText(S.segments.map((g) => `[${fmt(g.s)}] ${g.t}`).join("\n")) : toast("No transcript to copy yet.", "error")));

/* ---- points ---- */
const shotUrls = new Map<string, string>();
function revokeShot(sid: string | null, name: string | null) {
  if (!sid || !name) return;
  const key = `${sid}/${name}`;
  const u = shotUrls.get(key);
  if (u) { URL.revokeObjectURL(u); shotUrls.delete(key); }
}
function revokeSessionShots(sid: string) {
  const prefix = `${sid}/`;
  for (const [k, u] of shotUrls) {
    if (k.startsWith(prefix)) { URL.revokeObjectURL(u); shotUrls.delete(k); }
  }
}
async function shotUrl(name: string) {
  const key = `${S.sid}/${name}`;
  if (shotUrls.has(key)) return shotUrls.get(key) || null;
  const blob = await idb.get<Blob>("shots", key);
  if (!blob) return null;
  const u = URL.createObjectURL(blob); shotUrls.set(key, u); return u;
}
function pinPoint(time: number, quote: string) {
  const bucket = pinBucket();
  const p = newPoint(S.points, { bucket, quote: quote || "", time, text: "", screenshot: null, shot_time: null });
  changed("points");
  toast(`Added to ${plainLabel(bucket)}.`, "ok", { label: "Write a note", fn: () => { setTab("R"); setTimeout(() => $("pt-" + p.id)?.focus(), 50); } });
  return p;
}
/** One moment under its section: the note is editable in place, with the reviewer's own words below. */
function momentEl(p: Point) {
  const sel = el("select", { "data-b": p.id, "aria-label": "Move to another section" }) as HTMLSelectElement; bucketOptions(sel, p.bucket);
  const img = el("img", { class: "shot", alt: `Screenshot at ${fmt(p.shot_time ?? p.time)}`, hidden: !p.screenshot }) as HTMLImageElement;
  if (p.screenshot) shotUrl(p.screenshot).then((u) => { if (u) img.src = u; else img.hidden = true; });
  return el("div", { class: "moment", "data-id": p.id, tabindex: -1 },
    el("button", { class: "tc", type: "button", "data-a": "seek", text: fmt(p.time), title: "Jump there" }),
    el("div", { class: "mbody" },
      el("textarea", { id: "pt-" + p.id, "data-t": p.id, rows: 1, placeholder: "What did you think?", "aria-label": "Note at " + fmt(p.time) }, p.text),
      p.quote ? el("div", { class: "said" }, quoteIsGame(p, S.segments) ? el("span", { text: "From the game: " }) : null, el("q", { text: p.quote })) : null, img,
      el("div", { class: "acts" }, sel,
        S.file && !audioOnly() ? el("button", { class: "btn sm", type: "button", "data-a": "shot", text: p.screenshot ? "New screenshot" : "Screenshot" }) : null,
        p.screenshot ? el("button", { class: "btn sm", type: "button", "data-a": "unshot", text: "Remove screenshot" }) : null,
        el("button", { class: "btn sm danger", type: "button", "data-a": "del", text: "Delete" }))));
}
async function momentAction(b: HTMLElement, item: HTMLElement) {
  const id = item.dataset.id || "", p = S.points.points.find((x) => x.id === id); if (!p) return;
  const a = b.dataset.a;
  if (a === "seek") seek(p.time);
  else if (a === "del") {
    const removed = deletePoint(S.points, id), sid = S.sid;
    changed("points");
    if (removed) undoToast("Moment deleted.", () => { S.points.points.push(removed); changed("points"); }, async () => {
      if (removed.screenshot) { revokeShot(sid, removed.screenshot); await idb.del("shots", `${sid}/${removed.screenshot}`); }
    });
  }
  else if (a === "shot") {
    if (!needVideo("take screenshots")) return;
    try {
      if (!video.error && video.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(video.currentTime - p.time) > 0.5) {
        seek(p.time);
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); video.removeEventListener("seeked", done); video.removeEventListener("error", done); resolve(); };
          const timer = setTimeout(done, 2000);
          video.addEventListener("seeked", done, { once: true });
          video.addEventListener("error", done, { once: true });
        });
      }
      const { blob, time } = await grabFrame(video, S.file!, p.time);
      const name = shotName(p.id);
      if (!(await idb.put("shots", `${S.sid}/${name}`, blob))) throw new Error("the browser wouldn't store it");
      if (p.screenshot) { revokeShot(S.sid, p.screenshot); await idb.del("shots", `${S.sid}/${p.screenshot}`); }
      updatePoint(S.points, id, { screenshot: name, shot_time: time });
      changed("points"); toast("Screenshot added.", "ok");
    } catch (err) { toast("Couldn't grab a screenshot: " + errText(err), "error"); }
  } else if (a === "unshot") {
    if (p.screenshot) { revokeShot(S.sid, p.screenshot); await idb.del("shots", `${S.sid}/${p.screenshot}`); }
    updatePoint(S.points, id, { screenshot: null, shot_time: null });
    changed("points");
  }
}
$("pinBtn").addEventListener("click", () => { if (needFile("add a moment")) pinPoint(video.currentTime, curQuote()); });
const curQuote = () => (curSeg >= 0 && S.segments[curSeg] ? S.segments[curSeg].t : "");

/* ---- review ---- */
const plainLabel = (b: string) => bucketLabel(b).replace(/ \(rapid\)$/, "");
/** Sections opened by hand that hold nothing yet. */
const opened = new Set<string>();
const reviewBuckets = () => sectionBuckets(S.mode, S.points.points, S.rv);
const leftToCheck = () => unreviewedDrafts(S.rv, reviewBuckets(), S.points.points).length + (S.rv.ai_head ? 1 : 0);
/** Text boxes grow with their text, so the review reads like a page. */
const grows = !CSS.supports("field-sizing", "content");
function grow(t: HTMLTextAreaElement) { if (!grows || !t.offsetParent) return; t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; }
function growAll() { if (grows) document.querySelectorAll<HTMLTextAreaElement>("#secList textarea").forEach(grow); }
function exportBlocker(): string | null {
  const b = reviewBuckets();
  if (!b.length && !S.rv.verdict.trim()) return "Nothing to share yet. Fill your review first.";
  const d = unreviewedDrafts(S.rv, b, S.points.points);
  if (d.length + (S.rv.ai_head ? 1 : 0) > 3) return "Check the highlighted parts first. Then you can share it.";
  if (d.length || S.rv.ai_head) return `Check ${[S.rv.ai_head ? "the title and verdict" : "", ...d.map(plainLabel)].filter(Boolean).join(", ")} first.`;
  return null;
}
function renderReviewButtons() {
  const db = S.busy ? null : draftBlocker();
  $btn("draftBtn").disabled = !!S.busy || !!db;
  const empty = !Object.keys(S.rv.sections).length;
  $("draftRow").hidden = !empty || !S.segments.length;
  $("exportCard").hidden = empty && !S.points.points.length;
  why($("draftWhy"), S.busy === "draft" || !empty || !S.segments.length ? "" : db?.[0], db?.[1], db?.[2]);
  const xb = exportBlocker();
  for (const id of ["dlHtml", "dlMd", "dlZip", "cpItch", "cpMd"]) $btn(id).disabled = !!xb;
  why($("exportWhy"), xb);
  const rp = RP[S.settings.rProv];
  $("draftInfo").textContent = rp.kind === "chat" ? "Free, no API key" : `With ${rp.label.split(" (")[0]}`;
}
function renderReview() {
  const set = (id: string, v: string) => { const f = $in(id); if (document.activeElement !== f) f.value = v; };
  set("gameTitle", S.title); set("event", S.event); set("whoFor", S.rv.who_for); set("score", S.rv.score); set("verdict", S.rv.verdict); set("notes", S.notes);
  document.querySelectorAll<HTMLElement>("#modeSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  $("scoreField").hidden = S.mode === "rapid";
  $("headCheck").hidden = !S.rv.ai_head;
  const list = $("secList"), active = document.activeElement;
  const buckets = [...reviewBuckets(), ...[...opened].filter((b) => !reviewBuckets().includes(b))];
  renderAddSec(buckets);
  if (active instanceof HTMLTextAreaElement && list.contains(active)) { renderReviewButtons(); renderDraftBanner(buckets); return; } // don't rebuild under the cursor
  list.textContent = "";
  if (!buckets.length && S.busy === "draft") { list.append(skeleton(4)); return; }
  if (!buckets.length) {
    list.append(el("div", { class: "emptynote", text: S.segments.length ? "Claude writes the first draft. Then you edit it here." : "Your review appears here once there is a transcript." }));
  }
  for (const b of buckets) {
    const s = S.rv.sections[b], draft = !!(s?.draft && s.prose.trim()), pts = S.points.points.filter((p) => p.bucket === b).sort((x, y) => x.time - y.time), n = pts.length, aiPts = pts.some((p) => p.ai);
    const todo = draft || aiPts;
    list.append(el("section", { class: "sec-item" + (todo ? " todo" : ""), "data-b": b },
      el("div", { class: "hd" },
        el("h3", { text: plainLabel(b) }),
        todo ? el("button", { class: "btn sm tonal", type: "button", "data-a": "sign", text: "Looks right", "aria-label": `${plainLabel(b)} looks right` }) : s?.prose.trim() ? el("span", { class: "checked", text: "Checked" }) : null),
      el("div", { class: "sec-body" },
        el("textarea", { class: "prose", "data-sec": b, id: "sec-" + b, rows: 2, "aria-label": plainLabel(b), placeholder: "Write this section" }, s?.prose || ""),
        n ? el("div", { class: "moments" }, pts.map(momentEl)) : null)));
  }
  renderDraftBanner(buckets);
  renderReviewButtons();
  renderCounts();
  growAll();
}
function renderAddSec(shown: readonly string[]) {
  const sel = $sel("addSec"), rest = bucketsFor(S.mode).filter((b) => !shown.includes(b.id));
  sel.textContent = ""; sel.hidden = !rest.length || (!shown.length && !S.segments.length);
  sel.append(el("option", { value: "", text: "Add a section" }), ...rest.map((b) => el("option", { value: b.id, text: b.label })));
}
$("addSec").addEventListener("change", (e) => {
  const b = (e.target as HTMLSelectElement).value; if (!b) return;
  opened.add(b); renderReview(); $("sec-" + b).focus();
});
function renderDraftBanner(buckets: readonly string[]) {
  const d = unreviewedDrafts(S.rv, buckets, S.points.points).length + (S.rv.ai_head ? 1 : 0);
  $("draftBanner").hidden = !d;
  $("draftBannerTxt").textContent = `${d} ${d === 1 ? "part" : "parts"} left to check. Click any text to change it.`;
}
$("secList").addEventListener("input", (e) => {
  if (!(e.target instanceof HTMLTextAreaElement)) return;
  grow(e.target);
  const pid = e.target.dataset.t; if (pid) { updatePoint(S.points, pid, { text: e.target.value, ai: undefined }); schedulePersist(); renderCounts(); return; }
  const b = e.target.dataset.sec; if (!b) return;
  const cur = S.rv.sections[b];
  S.rv.sections[b] = { prose: e.target.value, draft: cur ? cur.draft : false, edited: true };
  if (!e.target.value.trim()) delete S.rv.sections[b];
  schedulePersist(); renderReviewButtons(); renderDraftBanner(reviewBuckets()); renderCounts();
});
// Rebuild once focus has left the review. Moving to a button inside it must not replace that button mid-click.
$("secList").addEventListener("focusout", () => setTimeout(() => { if (!$("secList").contains(document.activeElement)) renderReview(); }, 0));
$("secList").addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLSelectElement)) return;
  const id = e.target.dataset.b; if (id) { e.target.focus(); updatePoint(S.points, id, { bucket: e.target.value, ai: undefined }); changed("points", "review"); }
});
$("secList").addEventListener("click", (e) => {
  const btn = (e.target as Element).closest<HTMLElement>("button[data-a]"); if (!btn) return;
  const mo = btn.closest<HTMLElement>(".moment"); if (mo) { void momentAction(btn, mo); return; }
  const item = btn.closest<HTMLElement>(".sec-item"); if (!item) return;
  const b = item.dataset.b || "";
  if (S.rv.sections[b]) S.rv.sections[b].draft = false;
  for (const p of S.points.points) if (p.bucket === b) delete p.ai;
  changed("review", "points");
});
$("signAll").addEventListener("click", () => {
  const was = reviewBuckets().filter((b) => S.rv.sections[b]?.draft), pts = S.points.points.filter((p) => p.ai);
  const head = S.rv.ai_head;
  delete S.rv.ai_head;
  for (const b of was) S.rv.sections[b].draft = false;
  for (const p of pts) delete p.ai;
  changed("review", "points");
  undoToast("All marked as checked.", () => { if (head) S.rv.ai_head = true; for (const b of was) if (S.rv.sections[b]) S.rv.sections[b].draft = true; for (const p of pts) p.ai = true; changed("review", "points"); });
});
$("signHead").addEventListener("click", () => { delete S.rv.ai_head; changed("review"); });
$("modeSeg").addEventListener("click", (e) => { const b = (e.target as Element).closest<HTMLElement>("button[data-mode]"); if (!b) return; S.mode = b.dataset.mode as Mode; renderPinTo(); changed("review", "points"); });
for (const [id, fn] of [
  ["gameTitle", (v: string) => (S.title = v)],
  ["event", (v: string) => (S.event = v)],
  ["whoFor", (v: string) => { S.rv.who_for = v; delete S.rv.ai_head; }],
  ["score", (v: string) => (S.rv.score = v)],
  ["verdict", (v: string) => { S.rv.verdict = v; delete S.rv.ai_head; }],
  ["notes", (v: string) => (S.notes = v)],
] as [string, (v: string) => void][])
  $(id).addEventListener("input", (e) => { fn((e.target as HTMLInputElement | HTMLTextAreaElement).value); schedulePersist(); $("headCheck").hidden = !S.rv.ai_head; renderReviewButtons(); renderCounts(); if (id === "gameTitle") renderFileInfo(); });
$("draftBtn").addEventListener("click", runDraft);

/* ---- export ---- */
async function ensureSlug() {
  const all = await allSessions();
  const entries = all.filter((r) => r.review?.slug && r.id !== S.sid).map((r) => ({ slug: r.review.slug, session_id: r.id, title: r.title, date: r.date, mode: r.mode }));
  S.rv.slug = chooseSlug(S.rv.slug, S.title, S.sid!, entries);
  return S.rv.slug;
}
function pageFor(rec: SessionRecord, shotUrlFn: (name: string) => string | null) {
  return renderPage({ title: rec.title, mode: rec.mode === "rapid" ? "rapid" : "full", review: parseReview(JSON.stringify(rec.review)), points: (rec.points || emptyPoints()).points, shotUrl: shotUrlFn, fromGame: (p) => quoteIsGame(p, rec.segments || []), date: rec.date || new Date().toISOString() });
}
async function shotsDataUrls(rec: SessionRecord) {
  const map = new Map<string, string>();
  for (const p of rec.points?.points || []) if (p.screenshot) { const b = await idb.get<Blob>("shots", `${rec.id}/${p.screenshot}`); if (b) map.set(p.screenshot, await blobToDataUrl(b)); }
  return map;
}
/** A session's review as Markdown (sections in page order, field notes under each). */
function mdFor(rec: SessionRecord, shotPath: ((name: string) => string | null) | null) {
  const mode = rec.mode === "rapid" ? "rapid" : "full";
  const review = parseReview(JSON.stringify(rec.review)), pts = (rec.points || emptyPoints()).points;
  const secs = sectionBuckets(mode, pts, review).map((b) => ({
    label: bucketLabel(b).replace(/ \(rapid\)$/, ""),
    prose: review.sections[b]?.prose || "",
    notes: pts.filter((p) => p.bucket === b).sort((x, y) => x.time - y.time).map((p) => ({ time: p.time, text: p.text, quote: p.quote, shot: p.screenshot, game: quoteIsGame(p, rec.segments || []) })),
  }));
  const kicker = `${mode === "rapid" ? "Demo-day quick take" : "Full review"}${rec.event ? ` · ${rec.event}` : ""} · ${String(rec.date || "").slice(0, 10)}`;
  return reviewMarkdown(rec.title, review.verdict, review.who_for, mode === "full" ? review.score : "", secs, { kicker, shotPath: shotPath ?? undefined });
}
async function markExported() {
  await ensureSlug();
  if (S.rv.publish_state === "draft") S.rv.publish_state = "exported";
  await persistNow();
  renderLibrary();
}
function closePreview() {
  $("preview").hidden = true;
  $<HTMLIFrameElement>("pvFrame").srcdoc = "";
}
$("pvBtn").addEventListener("click", async () => {
  const shots = await shotsDataUrls(record());
  $<HTMLIFrameElement>("pvFrame").srcdoc = pageFor(record(), (n) => shots.get(n) || null);
  $("preview").hidden = false; $("pvClose").focus();
});
$("pvClose").addEventListener("click", closePreview);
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
  if (!recs.some((r) => r.id === S.sid)) recs.push(record());
  const files: ZipEntry[] = []; let entries: ReturnType<typeof upsertEntry> = [];
  for (const r of recs) {
    const rec = r.id === S.sid ? record() : r;
    const sl = rec.review.slug;
    files.push({ name: `${sl}/index.html`, data: pageFor(rec, (n) => `shots/${n}`) });
    files.push({ name: `${sl}/review.md`, data: mdFor(rec, (n) => `shots/${n}`) });
    for (const p of rec.points?.points || []) if (p.screenshot) {
      const b = await idb.get<Blob>("shots", `${rec.id}/${p.screenshot}`);
      if (b) files.push({ name: `${sl}/shots/${p.screenshot}`, data: new Uint8Array(await b.arrayBuffer()) });
    }
    entries = upsertEntry(entries, { slug: sl, session_id: rec.id, title: rec.title || "Untitled", date: rec.date || "", mode: rec.mode === "rapid" ? "rapid" : "full" });
  }
  files.unshift({ name: "index.html", data: renderIndex(entries) });
  await saveOut("review-site.zip", new Blob([zip(files) as unknown as BlobPart], { type: "application/zip" }), "application/zip");
  toast(`Saved ${entries.length} review${entries.length === 1 ? "" : "s"}. Upload the folder to any website host.`);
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
  if (S.points.points.some((p) => p.screenshot)) toast("A text file can't hold screenshots. The .zip has them.");
});

/* ---- clips tab ---- */
function renderClipProgress(c: ClipItem) {
  const pill = document.querySelector(`#clipList .item[data-id="${c.id}"] .pill`);
  if (pill && c.status === "saving") pill.textContent = `saving ${Math.round((c.progress || 0) * 100)}%`;
}
function renderClips() {
  const list = $("clipList"); list.textContent = "";
  $("saveAll").hidden = !S.clips.some((c) => c.status === "suggested");
  if (!S.clips.length) { list.append(el("div", { class: "emptynote", text: "Claude suggests clips here. You can also cut your own under the video." })); return; }
  const say: Partial<Record<ClipStatus, string>> = { saved: "Saved", saving: "Saving", error: "Didn't save" };
  [...S.clips].sort((a, b) => a.start - b.start).forEach((c) => {
    const time = (which: "start" | "end") => el("input", { type: "text", class: "time", value: fmt(c[which]), "data-time": which, inputmode: "numeric", "aria-label": which === "start" ? "Clip start" : "Clip end" });
    const item = el("div", { class: "clip", "data-id": c.id },
      el("div", { class: "hd" },
        el("input", { type: "text", class: "cliptitle", value: c.title, "data-title": "1", placeholder: `Clip at ${fmt(c.start)}`, "aria-label": "Clip name" }),
        say[c.status] ? el("span", { class: "pill " + c.status, text: say[c.status] }) : null),
      c.why ? el("p", { class: "muted", text: c.why }) : null,
      el("div", { class: "row" }, time("start"), el("span", { class: "muted", text: "to" }), time("end"), el("span", { class: "muted", text: `${Math.round(c.end - c.start)} seconds` })));
    if (c.status === "saved" && c.file) item.append(el("div", { class: "muted small", text: c.file }));
    if (c.status === "error" && c.error) item.append(el("div", { class: "small errtext", text: c.error }));
    item.append(el("div", { class: "row" },
      el("select", { "data-target": c.id, "aria-label": "Save as", id: "ct-" + c.id },
        Object.entries(TARGETS).map(([v, t]) => el("option", { value: v, text: t, selected: (c.target || "orig") === v }))),
      hasGameTrack() && c.target !== "chan" ? el("select", { "data-audio": c.id, "aria-label": "Sound", id: "ca-" + c.id },
        [["", "Usual sound"], ["clean", "Game only"], ["commentary", "Game and voice"], ["all", "Every track"]].map(([v, t]) => el("option", { value: v, text: t, selected: (c.audio || "") === v }))) : null,
      el("div", { class: "grow" }),
      el("button", { class: "btn sm danger", type: "button", "data-a": "rm", text: "Delete" }),
      el("button", { class: "btn sm", type: "button", "data-a": "prev", text: "Play" }),
      el("button", { class: "btn sm tonal", type: "button", "data-a": "save", disabled: c.status === "saving", text: c.status === "saved" ? "Save again" : "Save" })));
    list.append(item);
  });
}
$("clipList").addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLInputElement)) return;
  const c = S.clips.find((x) => x.id === (e.target as HTMLElement).closest<HTMLElement>(".clip")?.dataset.id); if (!c) return;
  const which = e.target.dataset.time as "start" | "end" | undefined;
  if (e.target.dataset.title) { c.title = e.target.value.trim(); schedulePersist(); return; }
  if (!which) return;
  const t = parseClock(e.target.value), next = { start: c.start, end: c.end, ...(t === null ? {} : { [which]: t }) };
  if (t === null || next.end - next.start < 0.5 || next.start < 0 || (S.duration && next.end > S.duration + 0.5)) toast("Use a time like 12:34, with the start before the end.", "error");
  else { Object.assign(c, next); if (c.status === "saved" || c.status === "error") c.status = c.ai ? "suggested" : "ready"; schedulePersist(); }
  changed("clips");
});
$("clipList").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("button[data-a]"); if (!b) return;
  const item = b.closest<HTMLElement>(".clip"); if (!item) return;
  const c = S.clips.find((x) => x.id === item.dataset.id); if (!c) return;
  if (b.dataset.a === "prev") { if (!needFile("play clips")) return; seek(c.start); video.play().catch(() => {}); S.previewEnd = c.end; }
  else if (b.dataset.a === "save") exportClip(c);
  else if (b.dataset.a === "rm") {
    const i = S.clips.indexOf(c);
    S.clips = S.clips.filter((x) => x !== c); changed("clips");
    undoToast("Clip deleted.", () => { S.clips.splice(Math.min(i, S.clips.length), 0, c); changed("clips"); });
  }
});
$("clipList").addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLSelectElement)) return;
  const ida = e.target.dataset.audio, idt = e.target.dataset.target;
  const c = S.clips.find((x) => x.id === (ida || idt)); if (!c) return;
  if (ida) c.audio = (e.target.value as ClipAudio) || undefined;
  if (idt) { c.target = e.target.value as ClipTarget; renderClips(); }
  schedulePersist();
});
$("saveAll").addEventListener("click", () => {
  const sug = S.clips.filter((c) => c.status === "suggested");
  if (!sug.length) return toast("There are no suggested clips yet.");
  if (!needVideo("save clips")) return;
  sug.forEach(exportClip);
});

/* ---- markers / chapters ---- */
function addMarker(t: number, note: string) { S.markers.push({ id: rid(), t, note: note || "" }); S.markers.sort((a, b) => a.t - b.t); changed("markers"); }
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
  if (!S.markers.length && !S.chapters.length) { list.append(el("div", { class: "emptynote", text: "Claude suggests chapters here." })); return; }
  S.chapters.forEach((c, i) => list.append(el("div", { class: "chapter" },
    el("button", { class: "tc", type: "button", "data-seek": c.t, text: fmt(c.t) }),
    el("input", { type: "text", value: c.title, "data-ch": i, "aria-label": "Chapter at " + fmt(c.t) }),
    el("button", { class: "btn sm danger", type: "button", "data-chdel": i, text: "Delete" }))));
  if (S.markers.length) {
    list.append(el("h3", { text: "Your notes for Claude" }));
    for (const m of S.markers) list.append(el("div", { class: "chapter", "data-id": m.id },
      el("button", { class: "tc", type: "button", "data-seek": m.t, text: fmt(m.t) }),
      el("input", { type: "text", value: m.note, "aria-label": "Note at " + fmt(m.t), id: "mk-" + m.id }),
      el("button", { class: "btn sm danger", type: "button", "data-del": m.id, text: "Delete" })));
  }
}
$("mkList").addEventListener("click", (e) => {
  const s = (e.target as Element).closest<HTMLElement>("[data-seek]"); if (s) return seek(+(s.dataset.seek || 0));
  const cd = (e.target as Element).closest<HTMLElement>("[data-chdel]");
  if (cd) {
    const i = +cd.dataset.chdel!, c = S.chapters[i]; if (!c) return;
    S.chapters = S.chapters.filter((x) => x !== c); changed("markers");
    undoToast("Chapter deleted.", () => { S.chapters.splice(Math.min(i, S.chapters.length), 0, c); changed("markers"); });
    return;
  }
  const d = (e.target as Element).closest<HTMLButtonElement>("[data-del]");
  if (d) {
    const i = S.markers.findIndex((m) => m.id === d.dataset.del), m = S.markers[i];
    if (m) { S.markers = S.markers.filter((x) => x !== m); changed("markers"); undoToast("Note deleted.", () => { S.markers.splice(Math.min(i, S.markers.length), 0, m); changed("markers"); }); }
  }
});
$("mkList").addEventListener("input", (e) => {
  if (!(e.target instanceof HTMLInputElement)) return;
  const ch = e.target.dataset.ch; if (ch) { const c = S.chapters[+ch]; if (c) { c.title = e.target.value; schedulePersist(); } return; }
  const it = e.target.closest<HTMLElement>(".chapter[data-id]");
  const m = it && S.markers.find((x) => x.id === it.dataset.id);
  if (m) { m.note = e.target.value; schedulePersist(); }
});
$("chAdd").addEventListener("click", () => {
  const t = Math.floor(video.currentTime || 0), c = { t, title: "New chapter" };
  S.chapters = [...S.chapters, c].sort((a, b) => a.t - b.t); renderMarkers(); changed("markers");
  requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-ch="${S.chapters.indexOf(c)}"]`)?.select()));
});
$("ytCopy").addEventListener("click", () => { const t = ytChapters(); t ? copyText(t) : toast("There are no chapters yet.", "error"); });
$("mkSave").addEventListener("click", () => (S.markers.length || S.chapters.length ? saveOut("chapters.txt", chaptersFile(), "text/plain") : toast("Nothing to save yet.", "error")));
function openMarker() {
  if (!needFile("leave a note")) return;
  S.markerAt = video.currentTime; $("markerAt").textContent = fmt(S.markerAt);
  $("markerBar").hidden = false; $in("markerNote").value = ""; $("markerNote").focus();
}
function closeMarker(save: boolean) {
  if (save && S.markerAt != null) { addMarker(S.markerAt, $in("markerNote").value.trim()); toast("Note added.", "ok"); }
  S.markerAt = null; $("markerBar").hidden = true;
}
$("markerNote").addEventListener("keydown", (e) => { if (e.key === "Enter") closeMarker(true); else if (e.key === "Escape") closeMarker(false); });
$("markerSave").addEventListener("click", () => closeMarker(true));
$("markerCancel").addEventListener("click", () => closeMarker(false));

/* ============================ library ============================ */
const STATUS_TXT: Record<Status, string> = { imported: "New", transcribed: "Transcript ready", "points pinned": "Started", drafted: "To check", "review done": "Ready to share", published: "Shared" };
const STATUS_CLS: Record<Status, string> = { imported: "", transcribed: "s-transcribed", "points pinned": "s-points", drafted: "s-drafted", "review done": "s-done", published: "s-published" };
function renderLibBadge() {
  $("nLib").textContent = sessionsCache.length ? String(sessionsCache.length) : "";
  const rows = libraryRows(), st = new Map(rows.map((r) => [r.session.id, r.status]));
  const next = queue.length ? nextInQueue(queue, (id) => st.get(id), S.sid) : null;
  $("nextBtn").hidden = !next;
  $("nextBtn").dataset.id = next || "";
}
function libRow(r: LibraryRow, inQueue: boolean) {
  const s = r.session, cur = s.id === S.sid;
  return el("div", { class: "libRow" + (cur ? " cur" : ""), "data-id": s.id },
    el("div", { class: "t" }, el("b", { text: s.title || s.recording_path || "Untitled" }),
      el("small", {
        text: [
          s.event, Number.isNaN(Date.parse(s.date)) ? "" : new Date(s.date).toLocaleDateString(undefined, { dateStyle: "medium" }), s.recording_path,
          r.partial_transcript ? "transcript not finished" : "",
        ].filter(Boolean).join(", "),
      })),
    el("span", { class: "status " + (STATUS_CLS[r.status] || ""), text: STATUS_TXT[r.status] }),
    el("button", { class: "btn sm" + (cur ? "" : " primary"), type: "button", "data-a": "open", disabled: cur, text: cur ? "Open now" : "Open" }),
    inQueue ? [el("button", { class: "btn sm", type: "button", "data-a": "up", text: "↑", "aria-label": "Move up" }), el("button", { class: "btn sm", type: "button", "data-a": "down", text: "↓", "aria-label": "Move down" }), el("button", { class: "btn sm", type: "button", "data-a": "unq", text: "Unqueue" })]
      : el("button", { class: "btn sm", type: "button", "data-a": queue.includes(s.id) ? "unq" : "q", text: queue.includes(s.id) ? "Remove from queue" : "Do next" }),
    inQueue ? null : el("button", { class: "btn sm danger", type: "button", "data-a": "del", text: "Delete" }));
}
const pendingDel = new Set<string>();
async function renderLibrary() {
  const ll = $("libList");
  if (!ll.childElementCount) { ll.textContent = ""; ll.append(skeleton(3)); }
  await allSessions();
  const rows = libraryRows().filter((r) => !pendingDel.has(r.session.id)), byId = new Map(rows.map((r) => [r.session.id, r]));
  queue = queue.filter((id) => byId.has(id));
  const ql = $("queueList"); ql.textContent = "";
  $("queueSec").hidden = !queue.length;
  for (const id of queue) { const row = byId.get(id); if (row) ql.append(libRow(row, true)); }
  const list = $("libList"); list.textContent = "";
  const found = searchRows(rows, $in("libSearch").value);
  if (!found.length) list.append(el("div", { class: "muted small", text: rows.length ? "Nothing matches." : "Your reviews will show up here." }));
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
async function libAction(e: Event) {
  const b = (e.target as Element).closest<HTMLButtonElement>("button[data-a]"); if (!b) return;
  const rowEl = b.closest<HTMLElement>(".libRow"); if (!rowEl) return;
  const id = rowEl.dataset.id || "", a = b.dataset.a;
  if (a === "open") { $("library").hidden = true; await openSession(id); }
  else if (a === "q") { queue = enqueue(queue, [id]); await saveQueue(); renderLibrary(); }
  else if (a === "unq") { queue = queue.filter((x) => x !== id); await saveQueue(); renderLibrary(); }
  else if (a === "up" || a === "down") {
    const i = queue.indexOf(id), j = a === "up" ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < queue.length) { [queue[i], queue[j]] = [queue[j], queue[i]]; await saveQueue(); renderLibrary(); }
  } else if (a === "del") {
    pendingDel.add(id); void renderLibrary();
    undoToast("Review deleted.", () => { pendingDel.delete(id); void renderLibrary(); }, async () => {
      pendingDel.delete(id);
      revokeSessionShots(id);
      await idb.del("sessions", id); await idb.delPrefix("shots", id + "/");
      queue = queue.filter((x) => x !== id); await saveQueue(); fileCache.delete(id);
      if (id === S.sid) { Object.assign(S, fresh()); S.loaded = false; $("main").hidden = true; $("empty").hidden = false; video.removeAttribute("src"); setNotice(""); }
      void renderLibrary();
    });
  }
}
$("libList").addEventListener("click", libAction);
$("queueList").addEventListener("click", libAction);
$("recentList").addEventListener("click", libAction);
$("libSearch").addEventListener("input", () => { void renderLibrary(); });
$("libBtn").addEventListener("click", async () => { $("library").hidden = false; await renderLibrary(); $("libClose").focus(); });
$("recentAll").addEventListener("click", () => $("libBtn").click());
$("libClose").addEventListener("click", () => ($("library").hidden = true));
$("libAdd").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
$("nextBtn").addEventListener("click", () => { const id = $("nextBtn").dataset.id; if (id) void openSession(id); });
$("libExport").addEventListener("click", async () => {
  if (!S.sid) return toast("Open a review first.", "error");
  await persistNow();
  const shots: Record<string, string> = {};
  for (const p of S.points.points) if (p.screenshot) { const b = await idb.get<Blob>("shots", `${S.sid}/${p.screenshot}`); if (b) shots[p.screenshot] = await blobToDataUrl(b); }
  const data = JSON.stringify({ format: "aggy-exegesis-project", version: 1, session: record(), shots });
  await saveOut(`${safeName(S.title || S.base)}.aggy.json`, data, "application/json");
});
$("libImport").addEventListener("click", () => $("projFile").click());
$("projFile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0]; input.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text()) as { format?: unknown; session?: Partial<SessionRecord>; shots?: Record<string, unknown> };
    if (d?.format !== "aggy-exegesis-project" || !d.session?.id || typeof d.session.id !== "string") throw new Error("that isn't an Aggy Exegesis project file");
    const all = await allSessions();
    let id = d.session.id;
    if (all.some((r) => r.id === id) || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      id = newSessionId(d.session.fileName || "import", new Date(), new Set(all.map((r) => r.id)));
    }
    const sess = { ...d.session, id } as SessionRecord;
    const usedSlugs = new Set(all.map((r) => r.review?.slug).filter(Boolean));
    if (sess.review?.slug && usedSlugs.has(sess.review.slug)) sess.review = { ...sess.review, slug: "" };
    await idb.put("sessions", id, sess);
    for (const [name, url] of Object.entries(d.shots || {})) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) continue;
      const b = dataUrlToBlob(url);
      if (b) await idb.put("shots", `${id}/${name}`, b);
    }
    $("library").hidden = true;
    await openSession(id);
  } catch (err) { toast("Import failed: " + errText(err), "error"); }
});

/* ============================ settings ============================ */
function resetKeyVisibility() {
  for (const [btn, inp] of [["sTKeyShow", "sTKey"], ["sRKeyShow", "sRKey"]] as const) {
    ($in(inp) as HTMLInputElement).type = "password";
    $btn(btn).textContent = "Show";
    $btn(btn).setAttribute("aria-pressed", "false");
  }
}
function openSettings() { renderSettingsFields(); $("settings").hidden = false; $("setClose").focus(); }
function closeSettings() { resetKeyVisibility(); $("settings").hidden = true; renderAll(); }
function renderSettingsFields() {
  const s = S.settings, tp = TP[s.tProv], rp = RP[s.rProv];
  $("setNote").textContent = ARTIFACT
    ? "API keys are stored only on this computer (in ~/.aggy-exegesis/settings.json with the desktop app, otherwise in this browser) and are only sent to the provider you pick."
    : "You don't need to change anything here. If you add an API key, it stays in this browser and only goes to the service you pick. Don't add one on a shared computer.";
  const tsel = $sel("sTProv");
  fillTProv(tsel);
  const rsel = $sel("sRProv");
  fillRProv(rsel);
  for (const o of rsel.options) if (o.value === "account") o.disabled = !P.sample || S.sampleDenied;
  tsel.value = s.tProv; rsel.value = s.rProv;
  const tCors = !ARTIFACT && tp.cors === "maybe" ? ". May not work from a web page." : "";
  $("tPrice").textContent = (tp.nokey ? "" : tp.price + ", rough price") + tCors + (ARTIFACT && !hasFs() && tp.kind !== "browser" ? " · needs the Claude desktop app" : "");
  $("browserBox").hidden = tp.kind !== "browser";
  const bs = $sel("sBModel");
  if (!bs.options.length) for (const m of BROWSER_MODELS) bs.append(el("option", { value: m.id, text: m.label }));
  bs.value = s.bModel;
  $("hwNote").textContent = "Nothing is uploaded. Works best in Chrome or Edge with a graphics card.";
  $("rowTUrl").hidden = !tp.custom; $in("sTUrl").value = s.tUrl;
  $("rowTKey").hidden = !!tp.nokey; $in("sTKey").value = s.tKeys[s.tProv] || "";
  const kl = $<HTMLAnchorElement>("tKeyLink"); kl.hidden = !(tp.keyUrl && tp.keyUrl.startsWith("https://")); if (!kl.hidden) kl.href = tp.keyUrl!;
  $("tKeyHint").hidden = tp.kind !== "deepgram";
  $("rowTModel").hidden = !!tp.nomodel || tp.kind === "local" || tp.kind === "browser";
  $in("sTModel").value = s.tModels[s.tProv] || tp.model || "";
  $in("sTModel").placeholder = tp.model || "";
  $in("sTLang").value = s.tLang; $("localBox").hidden = tp.kind !== "local";
  $sel("sLocalPreset").value = s.localPreset; $in("sLocalCmd").value = s.localCmd; $sel("sAudioFmt").value = s.audioFmt;
  $("rNote").textContent = rp.kind === "chat" ? "You copy one message into Claude, then paste the answer back." : rp.kind === "account" ? (P.sample && !S.sampleDenied ? "Uses your claude.ai account. The first draft asks for your OK." : "Not available here.")
    : ARTIFACT ? "Goes through the Claude desktop app (curl)." : rp.cors === "maybe" ? "May not work from a web page. If it fails, use copy and paste." : "";
  if (!ARTIFACT && (s.rProv === "ollama" || s.rProv === "lmstudio")) $("rNote").textContent += " Local servers must allow this site: for Ollama set OLLAMA_ORIGINS=* ; in LM Studio turn on CORS.";
  $("rowRBase").hidden = rp.kind !== "oai";
  $in("sRBase").value = s.rBases[s.rProv] || rp.base || "";
  $in("sRBase").placeholder = rp.base || "";
  $("rowRKey").hidden = rp.kind === "account" || rp.kind === "chat" || !!rp.nokey; $in("sRKey").value = s.rKeys[s.rProv] || "";
  const rl = $<HTMLAnchorElement>("rKeyLink"); rl.hidden = !(rp.keyUrl && rp.keyUrl.startsWith("https://")); if (!rl.hidden) rl.href = rp.keyUrl!;
  $("rowRModel").hidden = rp.kind === "account" || rp.kind === "chat";
  $in("sRModel").value = s.rModels[s.rProv] || rp.model || "";
  $in("sRModel").placeholder = rp.model || "";
  $sel("sStyle").value = s.style; $sel("sLength").value = s.length; $sel("sClipMode").value = s.clipMode; $sel("sBg").value = s.socialsBg; $in("sOutDir").value = s.outDir; $in("sSite").value = s.site;
  s.presets.forEach((n, i) => ($in("sP" + i).value = String(n)));
  $("wipeRow").hidden = !Object.values(s.tKeys).some(Boolean) && !Object.values(s.rKeys).some(Boolean);
  const saveFs = $("saveWeb").closest("fieldset");
  if (saveFs) saveFs.hidden = ARTIFACT && !hasFs();
  $("saveDesk").hidden = !hasFs();
  $("saveWeb").hidden = ARTIFACT;
  const canDir = !ARTIFACT && "showDirectoryPicker" in window;
  $("dirPick").hidden = !canDir; $("dirClear").hidden = !dirHandle;
  $("dirTxt").textContent = ARTIFACT ? "" : dirHandle ? `Files go into the folder "${dirHandle.name}" (one sub-folder per video).` : canDir ? "Files go to your downloads. You can pick a folder instead." : "Files go to your downloads.";
}
function bind(id: string, fn: (v: string) => void, ev = "input") {
  $(id).addEventListener(ev, (e) => { fn((e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value); saveSettings(); renderPipeline(); });
}
bind("sTProv", (v) => { S.settings.tProv = v; resetKeyVisibility(); renderSettingsFields(); renderTracks(); renderHw(); }, "change");
bind("sRProv", (v) => { S.settings.rProv = v; resetKeyVisibility(); renderSettingsFields(); }, "change");
bind("sTUrl", (v) => (S.settings.tUrl = v.trim()));
bind("sTKey", (v) => (S.settings.tKeys[S.settings.tProv] = v.trim()));
bind("sTModel", (v) => {
  const t = v.trim(), def = TP[S.settings.tProv].model || "";
  if (!t || t === def) delete S.settings.tModels[S.settings.tProv];
  else S.settings.tModels[S.settings.tProv] = t;
});
bind("sTLang", (v) => (S.settings.tLang = v.trim()));
bind("sBModel", (v) => { S.settings.bModel = v; renderHw(); renderSettingsFields(); }, "change");
bind("sLocalCmd", (v) => { S.settings.localCmd = v; S.settings.localPreset = ""; $sel("sLocalPreset").value = ""; });
bind("sAudioFmt", (v) => (S.settings.audioFmt = v as "wav" | "ogg"), "change");
bind("sLocalPreset", (v) => {
  const k = v as "" | keyof typeof LOCAL;
  S.settings.localPreset = k;
  if (k && LOCAL[k]) { S.settings.localCmd = LOCAL[k].cmd; S.settings.audioFmt = LOCAL[k].fmt; $in("sLocalCmd").value = LOCAL[k].cmd; $sel("sAudioFmt").value = LOCAL[k].fmt; }
}, "change");
bind("sRBase", (v) => {
  const t = v.trim(), def = RP[S.settings.rProv].base || "";
  if (!t || t === def) delete S.settings.rBases[S.settings.rProv];
  else S.settings.rBases[S.settings.rProv] = t;
});
bind("sRKey", (v) => (S.settings.rKeys[S.settings.rProv] = v.trim()));
bind("sRModel", (v) => {
  const t = v.trim(), def = RP[S.settings.rProv].model || "";
  if (!t || t === def) delete S.settings.rModels[S.settings.rProv];
  else S.settings.rModels[S.settings.rProv] = t;
});
bind("sStyle", (v) => (S.settings.style = v as Style), "change");
bind("sLength", (v) => (S.settings.length = v as Length), "change");
bind("sClipMode", (v) => { S.settings.clipMode = v as "lossless" | "accurate"; renderClipbar(); }, "change");
bind("sBg", (v) => (S.settings.socialsBg = v as BgMode), "change");
bind("sSite", (v) => (S.settings.site = v.trim()));
bind("sOutDir", (v) => { S.settings.outDir = v.trim() || DEFAULTS.outDir; renderClipbar(); });
for (let i = 0; i < 4; i++) bind("sP" + i, (v) => { const n = Math.round(+v); if (n >= 1 && n <= 600) { S.settings.presets[i] = n; renderClipbar(); } });
for (const [btn, inp] of [["sTKeyShow", "sTKey"], ["sRKeyShow", "sRKey"]] as const) $(btn).addEventListener("click", () => {
  const elInp = $in(inp) as HTMLInputElement;
  const show = elInp.type === "password"; elInp.type = show ? "text" : "password"; $(btn).textContent = show ? "Hide" : "Show"; $(btn).setAttribute("aria-pressed", String(show));
});
$("qProv").addEventListener("change", (e) => { S.settings.tProv = (e.target as HTMLSelectElement).value; saveSettings(); renderSettingsFields(); renderHw(); renderPipeline(); });
$("dirPick").addEventListener("click", async () => {
  try {
    const h = await win.showDirectoryPicker!({ id: "aggy-exegesis", mode: "readwrite" });
    dirHandle = h; await idb.put("kv", "dir", h);
    toast(`Saving into "${h.name}" from now on.`, "ok");
  } catch (e) { if ((e as { name?: string })?.name !== "AbortError") toast("Couldn't use that folder: " + errText(e), "error"); }
  renderSettingsFields(); renderClipbar();
});
$("dirClear").addEventListener("click", async () => { dirHandle = null; await idb.del("kv", "dir"); renderSettingsFields(); renderClipbar(); });
$("wipeKeys").addEventListener("click", () => {
  const was = { tKeys: { ...S.settings.tKeys }, rKeys: { ...S.settings.rKeys } };
  Object.assign(S.settings, { tKeys: {}, rKeys: {} }); saveSettings(); renderSettingsFields();
  undoToast("All API keys forgotten.", () => { Object.assign(S.settings, was); saveSettings(); renderSettingsFields(); });
});
$("setBtn").addEventListener("click", openSettings);
$("setClose").addEventListener("click", closeSettings);
for (const id of ["settings", "library", "preview"] as const) $(id).addEventListener("pointerdown", (e) => {
  if (e.target === $(id)) {
    if (id === "settings") closeSettings();
    else if (id === "preview") closePreview();
    else $(id).hidden = true;
  }
});

/* ============================ onboarding tour ============================ */
interface TourPage { title: string; render: () => HTMLElement[] }
const TOUR_PAGES: TourPage[] = [
  {
    title: "Drop in your recording",
    render: () => [
      el("p", { text: "A video, a stream VOD or just the audio. If you already have a transcript, drop that in instead." }),
      el("p", { text: ARTIFACT ? "Then press the pink button." : "Then press Make my review. The first time, it downloads a small speech model." }),
    ],
  },
  {
    title: "Claude writes the first draft",
    render: () => [
      el("p", { text: "It reads everything you said and writes each section: Character, Camera, Controls, The Good, The Bad and more. It also suggests clips and chapters." }),
      el("p", { text: "Reading dialogue out loud is fine. Claude marks those lines as the game's words and keeps them out of your opinions." }),
      el("p", { text: ARTIFACT ? "It uses your Claude account." : "You copy one message into Claude and paste the answer back. No API key." }),
    ],
  },
  {
    title: "You make it yours",
    render: () => [
      el("p", { text: "Click any text to change it. Click a time to hear what you said. Press Looks right when a section is good." }),
      el("p", { text: "Then share it as a web page, text or an itch.io comment. Only you set the score." }),
    ],
  },
];
let tourPage = 0;
function renderTour() {
  const page = TOUR_PAGES[tourPage];
  $("tourStepTxt").textContent = `Step ${tourPage + 1} of ${TOUR_PAGES.length}`;
  $("tourTitle").textContent = page.title;
  const body = $("tourBody"); body.textContent = "";
  body.append(...page.render());
  const dots = $("tourDots"); dots.textContent = "";
  for (let i = 0; i < TOUR_PAGES.length; i++) dots.append(el("i", { class: i === tourPage ? "on" : "" }));
  $btn("tourPrev").hidden = tourPage === 0;
  $btn("tourNext").textContent = tourPage === TOUR_PAGES.length - 1 ? "Get started" : "Next";
}
function openTour(startPage = 0) {
  tourPage = clamp(startPage, 0, TOUR_PAGES.length - 1);
  renderTour();
  $("tour").hidden = false;
  $btn("tourNext").focus();
}
function closeTour() {
  $("tour").hidden = true;
  lsSet("rd:onboarded", "1");
}
$("tourBtn").addEventListener("click", () => openTour(0));
$("tourSkip").addEventListener("click", closeTour);
$("tourPrev").addEventListener("click", () => { if (tourPage > 0) { tourPage--; renderTour(); } });
$("tourNext").addEventListener("click", () => { if (tourPage < TOUR_PAGES.length - 1) { tourPage++; renderTour(); } else closeTour(); });
$("tour").addEventListener("pointerdown", (e) => { if (e.target === $("tour")) closeTour(); });

/* ============================ wiring ============================ */
$("pickBtn").addEventListener("click", (e) => { e.stopPropagation(); S.pendingOpen = null; $("fileIn").click(); });
$("drop").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
$("drop").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileIn").click(); } });
$("changeBtn").addEventListener("click", () => { S.pendingOpen = null; $("fileIn").click(); });
async function takeFiles(files: FileList | File[]) {
  if (S.busy) { toast("Wait for this to finish, or cancel it first.", "error"); return; }
  const vids = [...files].filter((f) => isMediaFile(f.name, f.type));
  const tr = [...files].find((f) => /\.(srt|vtt|txt|json)$/i.test(f.name));
  if (!vids.length && tr) { void (S.sid ? importTranscript(tr) : openTranscriptOnly(tr)); return; }
  if (!vids.length) { if (files.length) toast("That isn't a recording. Use a video (MKV, MP4), audio (M4A, MP3) or a transcript.", "error"); return; }
  if (!$("tour").hidden) closeTour();
  $("library").hidden = true;
  const pending = S.pendingOpen; S.pendingOpen = null;
  if (!pending && vids.length > 1) return addRecordings(vids);
  await loadFile(vids[0], pending ?? undefined);
  if (tr && S.file === vids[0]) await importTranscript(tr);
}
$("fileIn").addEventListener("change", (e) => { const inp = e.target as HTMLInputElement; const f = [...(inp.files || [])]; inp.value = ""; void takeFiles(f); });
addEventListener("dragover", (e) => { e.preventDefault(); $("drop").classList.add("over"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
addEventListener("drop", (e) => { e.preventDefault(); $("drop").classList.remove("over"); const f = e.dataTransfer?.files; if (f?.length) void takeFiles(f); });
$("playBtn").addEventListener("click", togglePlay);
video.addEventListener("click", togglePlay);
$("speed").addEventListener("change", (e) => (video.playbackRate = +(e.target as HTMLSelectElement).value));
$("audioTrack").addEventListener("change", (e) => { S.audioTrack = +(e.target as HTMLSelectElement).value; S.trackManual = true; schedulePersist(); renderPipeline(); });
$("goBtn").addEventListener("click", () => void makeReview());
$("cancelBtn").addEventListener("click", cancelBusy);
$("inBtn").addEventListener("click", () => { S.inPt = video.currentTime; renderClipbar(); requestDraw(); });
$("outBtn").addEventListener("click", () => { S.outPt = video.currentTime; renderClipbar(); requestDraw(); });
function saveRange() {
  if (!needVideo("cut clips")) return;
  if (S.inPt == null || S.outPt == null) return toast("Set the start and the end first.", "error");
  const a = Math.min(S.inPt, S.outPt), b = Math.max(S.inPt, S.outPt), c = addClip(a, b);
  if (c) exportClip(c);
}
$("saveRange").addEventListener("click", saveRange);
$("kbBtn").addEventListener("click", () => { const h = !$("kbPop").hidden; $("kbPop").hidden = h; $("kbBtn").setAttribute("aria-expanded", String(!h)); });
document.addEventListener("pointerdown", (e) => {
  if ($("kbPop").hidden) return;
  const t = e.target;
  if (t instanceof Node && ($("kbPop").contains(t) || $("kbBtn").contains(t))) return;
  $("kbPop").hidden = true;
  $("kbBtn").setAttribute("aria-expanded", "false");
});
document.querySelectorAll<HTMLElement>(".tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab as TabId)));
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("tour").hidden) closeTour();
    if (!$("chat").hidden) closeChat();
    if (!$("settings").hidden) closeSettings();
    if (!$("library").hidden) $("library").hidden = true;
    if (!$("preview").hidden) closePreview();
    if (!$("markerBar").hidden) closeMarker(false);
    if (!$("kbPop").hidden) { $("kbPop").hidden = true; $("kbBtn").setAttribute("aria-expanded", "false"); }
    return;
  }
  if (!$("tour").hidden) {
    if (e.key === "ArrowLeft" && tourPage > 0) { tourPage--; renderTour(); e.preventDefault(); }
    else if (e.key === "ArrowRight") { if (tourPage < TOUR_PAGES.length - 1) { tourPage++; renderTour(); } else closeTour(); e.preventDefault(); }
    return;
  }
  const t = e.target as HTMLElement | null;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey || !S.file || !$("settings").hidden || !$("library").hidden || !$("preview").hidden || !$("chat").hidden) return;
  const k = e.key; let used = true;
  if (k === " ") { if (t?.tagName === "BUTTON") return; togglePlay(); }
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
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => requestDraw());
new MutationObserver(() => requestDraw()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
addEventListener("beforeunload", (e) => { persistNow(); if (S.busy) { e.preventDefault(); e.returnValue = ""; } });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") persistNow(); });

/* ============================ boot ============================ */
{ const raw = lsGet("rd:settings"); if (raw) { try { S.settings = mergeSettings(JSON.parse(raw)); } catch {} } }
renderMode(); renderSettingsFields(); renderClipbar(); renderPipeline();
const bootReady = (async () => {
  await loadQueue();
  await allSessions();
  renderRecent(); renderLibBadge();
  void checkModels();
})();
initPlatform(bootReady).catch((e) => { renderMode(); toast("Startup problem: " + errText(e), "error"); });

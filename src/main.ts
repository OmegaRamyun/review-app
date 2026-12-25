// Aggy Exegesis: one codebase, two builds.
//   web build      → static site / installable PWA; calls providers with fetch,
//                    in-browser Whisper, IndexedDB, normal downloads.
//   artifact build → single HTML file published as a Claude Artifact; uses the
//                    viewer's Claude account (sample), the desktop app's curl and
//                    files (desktop), and the downloads capability.
import "./style.css";
import { applyAiPoints, BUCKET_GROUPS, RAPID_BUCKETS, bucketLabel, bucketsFor, deletePoint, emptyPoints, filterPoints, newPoint, parsePoints, shotName, updatePoint, type Mode, type Point, type PointsFile } from "./points";
import { applyDraft, emptyReview, fmtStamp, parseReview, renderPage, placeClips, sectionBuckets, unreviewedDrafts, type PageClip, type ReviewFile } from "./review";
import { slugify, chooseSlug, hookLine, itchComment, normalizeSiteBase, renderIndex, reviewUrl, upsertEntry } from "./publish";
import { clipLimit, DRAG_LIMIT, gitUpload, mediaName, parseRepo, problemOf, repoSite, uploadPage, type Repo } from "./upload";
import { enqueue, isMediaFile, newSessionId, nextInQueue, parseQueue, searchRows, toRows, type LibraryRow, type Status } from "./library";
import { PAGE_BIG, pickStep, webSize, clipFileName, fmtBytes, gradientFrom, lengthWarnings, planClip, FALLBACK_GRADIENT, SOCIALS_MAX_LEN, type BgMode } from "./clip";
import { chunkRanges } from "./transcript";
import { fixLines, fixText, groundPoint, handFix, knownFixes, knownLines, listenFor, parseKnown, remember, isGameLine, quoteIsGame, exegesisBuckets, exegesisPrompt, parseClock, parseExegesis, reviewMarkdown, type Length, type Seg, type Style, type Fix } from "./exegesis";
import {
  BROWSER_MODELS, ROLES, RP, TP, apiErrorText, browserEta, encodeTrack, guessRoles, keepTracks, parseAssembly, parseDeepgram,
  parseEleven, parseOpenAI, parseSubs, parseTranscriptFile, toSRT, transcribeTrack, type ClipAudio, type Role, type TProv,
} from "./providers";
import literata from "./fonts/literata.woff2?url";
import archivo from "./fonts/archivo-heavy.woff2?url";
import { cutClip, encodeClip, extractAudio, grabFrame, pageCopy, probe, remuxToMp4, sampleColors, webCopy, webPicture, type Cancel, type PageCopy, type TrackMeta } from "./media";
import { zip, type ZipEntry } from "./zip";
import { idb, persistStorage } from "./store";
import { diffWords, parseRead, readPrompt, textAt, useEdit, type ReadInput, type Suggestion } from "./readover";
import { CHALLENGES, challengeTile, face, MARKS, mood, parseSignoff, signoffText } from "./signoff";
import { recordings } from "./files";
import { clipAround, linkClips, momentPrompt, parseMoment, quoteAt } from "./moments";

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
  /** Plays in the review page. Unset = yes once it is saved as a file. */
  page?: boolean;
  /** Section it shows in; "" = the end of the page. Unset = the section that talks about that moment. */
  bucket?: string;
  /** The moment it was added with. */
  point?: string;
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
  /** Words the transcript got wrong before, with the right ones. */
  known: Fix[];
  /** "owner/name" of the GitHub repository reviews are uploaded to. */
  repo: string;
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
    if (/"?full-access"?/.test(String(o.message))) return "Claude hasn't allowed this app to use files on your computer. Use the file access button at the top.";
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
  outDir: "~/Videos/Aggy Exegesis", localPreset: "wcpp", localCmd: "", audioFmt: "wav", site: "", known: [], repo: String(import.meta.env.VITE_REVIEWS_REPO || ""),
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
/** In its own Claude window the file calls exist before they are allowed, so ask for the permission itself. */
const hasFs = () => !!P.desktop?.fs && P.perm === "granted";
/** Its own window, but the person hasn't allowed file access (Claude turns it off after every update). */
const needsAllow = () => !!P.desktop?.fs && P.perm !== "granted";
const NO_ACCESS = /full-access|^(EPERM|ENOTSUP)\b/;
const fileCache = new Map<string, File>(); // session id → File opened since this page loaded
const keptIds = new Set<string>(); // reviews whose recording this browser keeps a copy of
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
  d.known = (Array.isArray(d.known) ? d.known : []).filter((f) => typeof f?.heard === "string" && typeof f?.meant === "string");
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
    const kept = lsSet("rd:settings", json); // also here, so losing file access doesn't lose the settings
    if (hasFs()) {
      try { const p = expand(SETTINGS_PATH); await P.desktop!.fs!.mkdir(dirname(p), { recursive: true }); await P.desktop!.fs!.writeFile(p, json); return; }
      catch (e) { if (NO_ACCESS.test(String((e as Error)?.message))) void checkAccess(); else if (!kept) toast("Couldn't save the settings file: " + errText(e), "error"); }
    }
    if (!kept) toast("This browser blocked saving settings. They'll be forgotten when you close the tab.", "error");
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
    recording_exists: fileCache.has(r.id) || keptIds.has(r.id),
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
      try {
        const path = await writeOut(name, blob, dirName);
        if (!quiet) toast("Saved " + flat, "ok", { label: "Show in folder", fn: () => P.desktop!.shell.showItemInFolder(path) });
        return path;
      } catch (e) {
        // File access was turned off while the app was open: save it as a normal download below.
        if (!NO_ACCESS.test(String((e as Error)?.message)) || !P.dl) throw e;
        void checkAccess();
      }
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
  if (P.desktop?.fs) {
    // Claude can answer "not known yet" while its window signs in, and the person can change it in Claude's own menu.
    if (P.perm === "unavailable") for (const ms of [1500, 5000, 12000]) setTimeout(() => void checkAccess(), ms);
    addEventListener("focus", () => void checkAccess());
  }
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
/** Look again at whether file access is on, and redraw only if it changed. */
async function checkAccess() {
  const d = P.desktop; if (!d?.fs) return;
  const now = await d.permissions.state("full-access").catch(() => "unavailable");
  if (now !== P.perm) { await refreshDesktop(); renderAll(); }
}
async function refreshDesktop() {
  const d = P.desktop;
  if (d) {
    try { P.os = await d.os.platform(); } catch {}
    try { P.perm = await d.permissions.state("full-access"); } catch { P.perm = "unavailable"; }
    try { P.install = d.install ? await d.install.state() : null; } catch { P.install = null; }
    if (hasFs()) { try { P.home = norm(await d.os.homedir()); } catch {} }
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
    $("permBtn").textContent = P.perm === "denied" ? "Turn on file access" : "Allow file access";
    $("installBtn").hidden = !(P.desktop && !hasFs() && P.install === "available");
    if (!hasFs() && !S.file && $("main").hidden)
      setNotice(needsAllow() ? "Inside Claude, this app needs file access to write a transcript. Claude asks again after each update. Everything else works without it, and your saved reviews are still here." : "Inside Claude in a browser, writing a transcript needs the Claude desktop app. You can bring a transcript you already have, and Claude fills the review from it.");
    else if (hasFs() && ($("noticeTxt").textContent || "").startsWith("Inside Claude")) setNotice("");
  }
  chip.hidden = !ARTIFACT; chip.className = "chip " + cls; $("modeTxt").textContent = txt;
}
/** Ask Claude for file access. Must start from a press. Never throws. */
async function askAccess() {
  const d = P.desktop; if (!d) return;
  try {
    await (P.perm === "denied" ? d.permissions.manage() : d.permissions.request(["full-access"]));
    try { P.desktop = ((await win.claude!.use("desktop")) as ClaudeDesktop | null) || d; } catch {}
    await refreshDesktop(); renderAll();
    if (hasFs()) toast("File access is on.", "ok");
  } catch (e) { toast(errText(e), "error"); }
}
$("permBtn").addEventListener("click", () => void askAccess());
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
const useCurl = () => ARTIFACT && hasFs() && !!P.desktop?.childProcess;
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
    if (needsAllow()) throw new Error("Claude hasn't allowed this app to use files on your computer. Use the file access button at the top, then try again.");
    if (ARTIFACT) throw new Error("Inside Claude, online services only work from the Claude desktop app with file access. Install this page as an app there, or use your Claude account and imported subtitles.");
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
  if (/whisper/i.test(tModel())) form.push(["prompt", `${listenFor(S.title, s.known).join(", ")}.`]);
  const r = okOrThrow(await http({ url, headers: tKey() ? { Authorization: "Bearer " + tKey() } : {}, form }));
  return parseOpenAI(parseJson(r, prov.short), pc.offset, pc.dur);
}
async function tDeepgram(pc: ChunkBlob) {
  let url = `https://api.deepgram.com/v1/listen?model=${encodeURIComponent(tModel() || "nova-3")}&smart_format=true&punctuate=true&utterances=true`;
  const base = url, lang = S.settings.tLang ? `&language=${encodeURIComponent(S.settings.tLang)}` : "&detect_language=true";
  if (/^nova-3/.test(tModel() || "nova-3")) url += listenFor(S.title, S.settings.known).map((w) => `&keyterm=${encodeURIComponent(w)}`).join("");
  const ask = (u: string) => http({ url: u + lang, headers: { Authorization: "Token " + tKey() }, body: pc.blob, contentType: "audio/ogg" });
  let got = await ask(url); if (got.status === 400 && url !== base) got = await ask(base); // some languages take no word list
  const r = okOrThrow(got);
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
    let tpl = S.settings.localCmd || LOCAL.wcpp.cmd;
    if (/whisper-cli/.test(tpl) && !/--prompt/.test(tpl)) tpl += ` --prompt "${listenFor(S.title, S.settings.known).map((w) => w.replace(/[^\p{L}\p{N} -]/gu, "")).join(", ")}"`;
    const cmd = expandTpl(tpl).replaceAll("{audio}", path).replaceAll("{outdir}", outdir).replaceAll("{outbase}", `${outdir}/audio`);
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
  // The one that is open is kept last, so it is the newest.
  void (async () => { for (let i = Math.min(files.length, 3) - 1; i >= 0; i--) await keepRecording(ids[i], files[i]); })();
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
  if (S.sid === id && S.file === file) void keepRecording(id, file);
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
/** Keep a copy in the background, so the review opens with its video next time. */
async function keepRecording(id: string, file: File) {
  if (await recordings.keep(id, file)) keptIds.add(id);
  else toast("There is no room to keep this recording in the app. You'll need to pick it again next time.");
}
/** Switch to a session. With no file, its transcript/points/review still open; video features ask for the recording. */
async function openSession(id: string, file?: File | null) {
  if (S.busy) { toast("Wait for this to finish, or cancel it first.", "error"); return; }
  const seq = ++openSeq;
  if (S.sid && S.loaded) await persistNow();
  const rec = await idb.get<SessionRecord>("sessions", id);
  if (seq !== openSeq) return;
  if (!rec) { toast("That review is gone.", "error"); return; }
  file = file || fileCache.get(id) || (await recordings.get(id));
  if (seq !== openSeq) return;
  if (file) fileCache.set(id, file);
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
  opened.clear(); closeAdder(); lastSec = ""; clearClipEls(); S.inPt = S.outPt = null; S.loaded = false; S.pendingOpen = null; S.warnedClean = false; S.markerAt = null;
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
  coverOpen = false;
  const [bad, good] = String(import.meta.env.VITE_MOVE_REVIEW || "").split(":"); // this copy's owner asked for the new address
  if (good && S.rv.slug === bad && !sessionsCache.some((r) => r.id !== id && r.review?.slug === good)) moveSlug(good);
  link();
  S.loaded = true;
  await persistNow();
  await allSessions();
  if (seq !== openSeq) return;
  renderAll();
  void pruneMedia(id, S.clips, S.points.points);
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
  let forPage: Blob | null = null;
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
        forPage = new Blob([bytes], { type: "video/mp4" });
        await saveOut("clips/" + fname, forPage, "video/mp4", true, dirName);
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
          const blob = new Blob([res.bytes], { type: job.ext === "webm" ? "video/webm" : "video/mp4" });
          forPage ??= blob;
          await saveOut("clips/" + fname, blob, null, true, dirName);
          saved.push(`${fname} (${fmtBytes(res.bytes.byteLength)}${res.attempts > 1 ? `, ${res.attempts} tries` : ""})`);
        }
      }
    } finally { clearInterval(tick); }
    c.status = "saved"; c.file = saved.join(", ");
    toast("Clip saved: " + saved.join(", "), "ok", hasFs() ? { label: "Show in folder", fn: () => P.desktop!.shell.showItemInFolder(`${projDir(dirName)}/clips`) } : null);
  } catch (e) { c.status = "error"; c.error = errText(e); toast("Clip failed: " + c.error, "error"); }
  if (S.sid === snap.sid) { link(); changed("clips", "points"); }
  // Keep a copy for the review page. If this fails, the page export makes it again from the recording.
  if (c.status === "saved" && forPage) {
    try { await keepForPage(snap.sid, c, forPage); if (S.sid === snap.sid) changed("clips"); } catch { /* made again at export */ }
  }
}
const inPage = (c: Pick<ClipItem, "page" | "status">) => c.page ?? c.status === "saved";
/** Cut a clip for the review page only. Nothing is written to the person's disk. */
function addToPage(c: ClipItem) {
  if (!needVideo("add clips")) return;
  const sid = S.sid, was = c.status === "saved" ? "saved" : c.ai ? "suggested" : "ready";
  c.status = "saving"; c.error = ""; c.progress = 0; c.page = true; link(); changed("clips", "points");
  clipQueue = clipQueue.then(async () => {
    if (!sid || S.sid !== sid || !S.file || !S.clips.includes(c)) { c.status = was; return; }
    const tick = setInterval(() => { if (S.sid === sid) renderClipProgress(c); }, 300);
    try {
      const keep = S.tracks.length ? keepTracks(c.audio || S.settings.clipAudio, S.tracks, S.roles) : null;
      await keepForPage(sid, c, new Blob([await cutClip(S.file, { start: c.start, end: c.end }, keep, false, (p) => (c.progress = p))], { type: "video/mp4" }));
      c.status = was;
    } catch (e) { c.status = "error"; c.page = undefined; c.error = errText(e); toast("Couldn't add the clip: " + c.error, "error"); }
    finally { clearInterval(tick); }
    if (S.sid === sid) changed("clips");
  });
}
/** A saved clip as the review page plays it, stored beside the screenshots. The range tells a stale copy from a fresh one. */
interface StoredClip extends PageCopy { start: number; end: number; /** The small copy that goes on the web, and the step it was made with. */ web?: { step: number; video: Blob; width: number; height: number } }
const clipKey = (sid: string, id: string) => `${sid}/clip-${id}`;
async function keepForPage(sid: string, c: Pick<ClipItem, "id" | "start" | "end">, saved: Blob): Promise<StoredClip> {
  const { start, end } = c, copy: StoredClip = { ...(await pageCopy(saved)), start, end };
  if (!(await idb.put("shots", clipKey(sid, c.id), copy))) toast("This browser has no room left to keep the clip. Save the page before you close the app.", "error");
  dropClipEl(c.id);
  return copy;
}
/** Clips and pictures that were deleted from this review. */
async function pruneMedia(sid: string, clips: readonly ClipItem[], points: readonly Point[]) {
  const live = new Set([...clips.map((c) => clipKey(sid, c.id)), ...points.map((p) => `${sid}/${p.screenshot}`), `${sid}/${S.sid === sid ? S.rv.cover : ""}`]);
  if (S.sid !== sid) return;
  for (const k of await idb.keys("shots")) if ((k.startsWith(`${sid}/clip-`) || k.startsWith(`${sid}/shot-`)) && !live.has(k)) await idb.del("shots", k);
}
/** Give every clip in the page a moment, so it has a note, a quote and a section like any other. */
function link(suggested = false) {
  const made = linkClips(S.points, [...S.clips].sort((a, b) => +inPage(b) - +inPage(a)), S.segments, (c) => placeClips([c], reviewBuckets(), S.points.points, S.rv)[0] ?? null, () => true, (c) => inPage(c) || (suggested && !!c.ai));
  for (const p of made) if (S.clips.some((c) => c.point === p.id && c.ai && !inPage(c))) p.ai = true;
}
const clipOf = (p: Point) => S.clips.find((c) => c.point === p.id);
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
  if (addAt && S.file && document.activeElement !== adder.time) setAddTime(video.currentTime || 0);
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
  if (needsAllow()) return ["Writing a transcript needs file access. Use the file access button at the top, or bring a transcript you already have."];
  if (ARTIFACT && !hasFs()) return ["Inside Claude, transcription services need the Claude desktop app with file access. You can bring a transcript you already have instead."];
  if (prov.kind === "local" && !hasFs()) return ["The Whisper command needs the Claude desktop app with file access."];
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
    S.tr!.complete = true;
    S.segments = Object.keys(S.tr!.done).sort((a, b) => +a - +b).flatMap((k) => S.tr!.done[+k]).sort((a, b) => a.s - b.s);
    S.fixes = withKnown([]);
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
function draftBlocker() {
  return !S.segments.length && !S.markers.length && !S.points.points.length ? ["This needs a transcript first."] as [string, string?, (() => void)?] : aiBlocker(openChat);
}
/** Why the chosen AI can't be asked now. `paste` is the way that always works. */
function aiBlocker(paste: () => void): [string, string?, (() => void)?] | null {
  const rp = S.settings.rProv, prov = RP[rp];
  if (rp === "chat") return null;
  const byHand = ["Copy and paste instead", paste] as [string, () => void];
  if (rp === "account") {
    if (!ARTIFACT || !P.sample) return ["Your Claude account only works inside Claude.", ...byHand];
    if (S.sampleDenied) return ["This page isn't allowed to use your Claude account.", ...byHand];
    return null;
  }
  if (needsAllow()) return ["That service needs file access. Use the file access button at the top.", ...byHand];
  if (ARTIFACT && !hasFs()) return ["That service doesn't work inside Claude in a browser.", ...byHand];
  if (!rModel()) return ["Set a model for this review AI in Settings.", "Open Settings", openSettings];
  if (prov.kind === "oai" && !rBase()) return ["Set the base URL for this review AI in Settings.", "Open Settings", openSettings];
  if (!prov.nokey && !prov.keyOptional && !rKey()) return [`Add your ${prov.label.split(" (")[0]} API key in Settings.${rp === "gemini" ? " Gemini has a free tier: get a key at aistudio.google.com/apikey." : ""}`, "Open Settings", openSettings];
  return null;
}
async function viaAccount(prompt: string, say = (n: number) => setProg(null, `Writing the review… ${n.toLocaleString()} characters so far`), signal = S.abort?.signal) {
  let tier = "default";
  try { const lim = await P.sample!.limits(); if (lim?.modelTiers?.includes("complex")) tier = "complex"; } catch {}
  const ask = (input: Parameters<ClaudeSample>[0], sofar: number) => P.sample!(input, { signal, modelTier: tier, cache: false, onText: ({ text }) => say(sofar + text.length) });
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
const fillInput = () => ({ title: S.title, mode: S.mode, style: S.settings.style, length: S.settings.length, notes: S.notes, who_for: S.rv.who_for, segments: S.segments, markers: S.markers, points: S.points.points, known: S.settings.known });
/** Put an AI's answer into the project: sections, points in their buckets, clips, chapters and misheard words. */
function applyFill(raw: string) {
  const res = parseExegesis(raw, exegesisBuckets(S.mode, S.points.points), S.duration || Infinity, S.segments, bucketsFor(S.mode).map((b) => b.id));
  if (!Object.keys(res.sections).length && !res.points.length) throw new Error("That answer had nothing for this review. Try again.");
  const again = Object.keys(S.rv.sections).length > 0, sid = S.sid;
  const was = structuredClone({ rv: S.rv, points: S.points, chapters: S.chapters, fixes: S.fixes, title: S.title }), wasGame = S.segments.map((g) => g.game), wasClips = [...S.clips], wasHome = S.clips.map((c) => [c.point, c.bucket] as const);
  const { filled, kept } = applyDraft(S.rv, res.sections);
  const file = S.base.replace(/[_]+/g, " ");
  if (res.head.title && (!S.title.trim() || S.title === file || S.title === S.base)) { S.title = res.head.title; S.rv.ai_head = true; }
  if (res.head.verdict && (S.rv.ai_head || !S.rv.verdict.trim())) { S.rv.verdict = res.head.verdict; S.rv.ai_head = true; }
  if (res.head.who_for && (S.rv.ai_head || !S.rv.who_for.trim())) { S.rv.who_for = res.head.who_for; S.rv.ai_head = true; }
  const sorted = applyAiPoints(S.points, res.points);
  if (res.chapters.length) S.chapters = res.chapters;
  if (res.clips.length) {
    S.clips = S.clips.filter((c) => c.page || !(c.ai && c.status === "suggested"));
    for (const c of res.clips) if (!S.clips.some((k) => Math.abs(k.start - c.start) < 3)) S.clips.push({ id: rid(), start: c.start, end: c.end, title: c.title, why: c.why, status: "suggested", ai: true, target: "orig" });
  }
  if (res.game) { const own = new Set(res.game); S.segments.forEach((g, i) => { if (own.has(i)) g.game = true; else delete g.game; }); }
  S.fixes = withKnown(res.fixes);
  link(true);
  S.pipe.draft = "done"; setProg(1, "Your review is filled in."); setTab("R");
  const msg = `Wrote ${filled.length} sections from ${sorted} ${sorted === 1 ? "moment" : "moments"}.${kept.length ? ` Kept ${kept.length} you edited.` : ""}`;
  if (again) undoToast(msg, () => { if (S.sid !== sid) return; wasClips.forEach((c, i) => { [c.point, c.bucket] = wasHome[i]; }); S.rv = was.rv; Object.assign(S, { points: was.points, chapters: was.chapters, fixes: was.fixes, title: was.title, clips: wasClips }); S.segments.forEach((g, i) => { if (wasGame[i]) g.game = true; else delete g.game; }); renderAll(); schedulePersist(); });
  else toast(msg, "ok");
  renderFileInfo();
  changed("segments", "review", "points", "clips", "markers");
  void addPictures(true);
}

/* ---- the no-key way: copy the request into any AI chat, paste the answer back ---- */
/** What the paste window is for: filling the review, or the last read. */
const CHATS = {
  fill: { copy: "Copy your transcript with the instructions, and open Claude.", done: "Fill my review", prompt: () => exegesisPrompt(fillInput()).prompt, take: (t: string) => applyFill(t) },
  read: { copy: "Copy your review with the instructions, and open Claude.", done: "Show the suggestions", prompt: () => readPrompt(readInput()), take: (t: string) => applyRead(t) },
};
let chatFor: keyof typeof CHATS = "fill";
const openChat = () => showChat("fill");
function showChat(kind: keyof typeof CHATS) {
  chatFor = kind; $("chatStep").textContent = CHATS[kind].copy; $("chatFill").textContent = CHATS[kind].done;
  const warn = kind === "fill" ? exegesisPrompt(fillInput()).warn : "";
  $("chatWarn").hidden = !warn; $("chatWarn").textContent = warn;
  $("chatErr").hidden = true;
  $("chat").hidden = false; $("chatCopy").focus();
}
const closeChat = () => { $("chat").hidden = true; };
function chatFill(quiet: boolean) {
  const box = $("chatIn") as HTMLTextAreaElement;
  try { CHATS[chatFor].take(box.value); } catch (e) {
    if (quiet && box.value.trim().length < 40) return;
    $("chatErr").hidden = false;
    $("chatErr").textContent = /JSON|sections|list of sugg/.test(errText(e)) ? "That isn't the whole answer. Copy all of it, from the first { to the last }, and paste it again." : errText(e);
    return;
  }
  box.value = ""; $btn("chatFill").disabled = true; $("chatErr").hidden = true; closeChat();
}
$("chatCopy").addEventListener("click", async () => { await copyText(CHATS[chatFor].prompt()); window.open("https://claude.ai/new", "_blank", "noopener"); });
$("chatCopyOnly").addEventListener("click", () => copyText(CHATS[chatFor].prompt()));
$("chatIn").addEventListener("input", (e) => { $btn("chatFill").disabled = !(e.target as HTMLTextAreaElement).value.trim(); $("chatErr").hidden = true; });
$("chatIn").addEventListener("paste", () => setTimeout(() => chatFill(true), 0));
$("chatFill").addEventListener("click", () => chatFill(false));
$("chatClose").addEventListener("click", closeChat);
$("chatKeys").addEventListener("click", () => { closeChat(); openSettings(); $("sRProv").focus(); });
$("chat").addEventListener("pointerdown", (e) => { if (e.target === $("chat")) closeChat(); });

/* ---- misheard words ---- */
/** Claude's fixes, and the ones made before that this transcript needs too. */
const withKnown = (fixes: readonly Fix[]): Fix[] => [...fixes, ...knownFixes(S.settings.known, S.segments).filter((k) => !fixes.some((f) => f.heard.toLowerCase() === k.heard.toLowerCase()))];
/** Put the right words in the transcript and everywhere in the review. Returns how to take it back. */
function fixWords(list: readonly Fix[]): () => void {
  const segs = S.segments, lines = segs.map((g) => g.t), points = S.points.points.map((p) => [p, p.quote, p.text] as const), secs = Object.entries(S.rv.sections).map(([, s]) => [s, s.prose] as const);
  const head = [S.rv.verdict, S.rv.who_for], clips = [...S.clips, ...S.chapters].map((c) => [c, c.title] as const), was = S.fixes, known = S.settings.known, sid = S.sid;
  for (const f of list) {
    for (const i of fixLines(segs, f)) segs[i].t = fixText(segs[i].t, f);
    for (const [p] of points) { p.quote = fixText(p.quote, f); p.text = fixText(p.text, f); }
    for (const [s] of secs) s.prose = fixText(s.prose, f);
    for (const [c] of clips) c.title = fixText(c.title, f);
    S.rv.verdict = fixText(S.rv.verdict, f); S.rv.who_for = fixText(S.rv.who_for, f);
    S.settings.known = remember(S.settings.known, f);
  }
  S.fixes = S.fixes.filter((f) => !list.some((x) => x.heard === f.heard)); saveSettings();
  changed("segments", "points", "review", "clips", "markers");
  return () => {
    if (S.sid !== sid || S.segments !== segs) return;
    lines.forEach((t, i) => (segs[i].t = t)); for (const [p, q, t] of points) { p.quote = q; p.text = t; } for (const [s, t] of secs) s.prose = t; for (const [c, t] of clips) c.title = t;
    [S.rv.verdict, S.rv.who_for] = head; S.fixes = was; S.settings.known = known; saveSettings();
    changed("segments", "points", "review", "clips", "markers");
  };
}
function applyFixes(list: readonly Fix[]) {
  const back = fixWords(list);
  undoToast(list.length === 1 ? `Changed "${list[0].heard}" to "${list[0].meant}" everywhere.` : `Fixed ${list.length} misheard words.`, back);
}
/** A word corrected by hand is remembered, and offered for the other places it appears. */
function learnFrom(was: string, now: string) {
  const f = handFix(was, now); if (!f) return;
  S.settings.known = remember(S.settings.known, f); saveSettings();
  const re = (t: string) => fixText(t, f) !== t;
  const n = fixLines(S.segments, f).length + S.points.points.filter((p) => re(p.quote) || re(p.text)).length + Object.values(S.rv.sections).filter((s) => re(s.prose)).length;
  if (n) toast(`"${f.heard}" is in ${n} more ${n === 1 ? "place" : "places"}.`, undefined, { label: `Change ${n === 1 ? "it" : "them"} too`, fn: () => applyFixes([f]) });
}
/** Play the few seconds around a line. */
function listen(t: number) {
  if (!needFile("listen to it")) return;
  const g = S.segments.find((x) => x.s === t);
  seek(Math.max(0, t - 1)); video.play().catch(() => {}); S.previewEnd = (g?.e ?? t + 3) + 1;
}
function renderFixes() {
  const box = $("fixBox"), live = S.fixes.map((f, i) => ({ f, i, at: fixLines(S.segments, f) })).filter((x) => x.at.length);
  box.hidden = !live.length; box.textContent = "";
  if (!live.length) return;
  box.append(
    el("div", { class: "row" }, el("b", { text: live.length === 1 ? "1 word may be misheard" : `${live.length} words may be misheard` }), el("div", { class: "grow" }),
      el("button", { class: "btn sm primary", type: "button", "data-fix": "all", text: live.some((x) => x.f.unsure) ? "Fix the sure ones" : "Fix all", hidden: live.every((x) => x.f.unsure) })),
    el("div", { class: "fix-list" }, live.map(({ f, i, at }) => el("div", { class: "fix" },
      el("button", { class: "tc", type: "button", "data-seek": S.segments[at[0]].s, title: S.segments[at[0]].t, text: fmt(S.segments[at[0]].s) }),
      el("span", { class: "fix-words" }, el("s", { text: f.heard }), " → ", el("b", { text: f.meant }), f.unsure ? el("span", { class: "muted small", text: " Not sure. Listen first." }) : null, at.length > 1 ? el("span", { class: "muted small", text: ` ${at.length} places` }) : null),
      el("button", { class: "btn sm", type: "button", "data-fix": i, text: "Fix", "aria-label": `Change ${f.heard} to ${f.meant}` }),
      el("button", { class: "btn sm", type: "button", "data-leave": i, text: "Leave", "aria-label": `Leave ${f.heard} as it is` })))));
}
$("fixBox").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>("button"); if (!b) return;
  if (b.dataset.seek) listen(+b.dataset.seek);
  else if (b.dataset.fix === "all") applyFixes(S.fixes.filter((f) => !f.unsure && fixLines(S.segments, f).length));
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
    max = await askLimit(max);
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
    if (p.has("review") || p.has("points") || p.has("clips")) renderReview();
    if (p.has("points")) renderTranscript();
    renderCounts(); renderPipeline(); requestDraw();
  });
}
function renderAll() {
  renderMode(); renderFileInfo(); renderClipbar(); renderPipeline(); renderTracks(); renderRoles();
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
  else if (b.dataset.act === "pin") { if (S.file) seek(g.s); openAdder("", g.s); }
  else if (b.dataset.act === "whose") {
    g.mark = isGameLine(g) ? "me" : "game";
    const list = $("segList"), top = list.scrollTop;
    changed("segments", "review"); requestAnimationFrame(() => requestAnimationFrame(() => (list.scrollTop = top)));
  }
  else if (b.dataset.act === "clip") {
    if (!needVideo("cut clips")) return;
    const at = clipAround(S.segments, g.s + 0.01, S.duration || Infinity), c = addClip(at.start, at.end);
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
  if (v && v !== g.t) { const was = g.t; g.t = v; changed(); learnFrom(was, v); } else tx.textContent = g.t;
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
    S.segments = segs; S.tr = null; S.fixes = withKnown([]);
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
/** Moments Claude is writing the note for right now. */
const asking = new Set<string>();
const canGrab = () => !!S.file && !audioOnly();
/** One moment under its section: a note, the words said there, and a picture or a clip. All of it is edited in place. */
function momentEl(p: Point) {
  const sel = el("select", { "data-b": p.id, "aria-label": "Move to another section" }) as HTMLSelectElement; bucketOptions(sel, p.bucket);
  const c = clipOf(p), film = c && inPage(c), can = canGrab();
  const img = el("img", { class: "shot", alt: `Screenshot at ${fmt(p.shot_time ?? p.time)}`, hidden: !p.screenshot }) as HTMLImageElement;
  if (p.screenshot && !film) shotUrl(p.screenshot).then((u) => { if (u) img.src = u; else img.hidden = true; });
  const btn = (a: string, text: string, cls = "") => el("button", { class: `btn sm ${cls}`, type: "button", "data-a": a, text });
  return el("div", { class: "moment", "data-id": p.id, tabindex: -1 },
    el("button", { class: "tc", type: "button", "data-a": "seek", text: fmt(p.time), title: "Jump there" }),
    el("div", { class: "mbody" },
      el("textarea", { id: "pt-" + p.id, "data-t": p.id, rows: 1, placeholder: asking.has(p.id) ? "Claude is writing this…" : "What did you think?", "aria-label": "Note at " + fmt(p.time) }, p.text),
      quoteIsGame(p, S.segments) ? el("span", { class: "muted small gamesaid", text: "From the game:" }) : null,
      el("textarea", { class: "said" + (p.quote ? "" : " none"), id: "pq-" + p.id, "data-q": p.id, rows: 1, placeholder: "What you said", "aria-label": "What you said at " + fmt(p.time) }, p.quote),
      film ? null : img,
      c ? el("div", { class: "sclip" + (film ? "" : " offer"), "data-clip": c.id },
        film && c.status !== "saving" ? clipVideo(c) : null,
        c.status === "saving" ? el("p", { class: "muted small", text: "Getting your clip ready…" })
          : film ? null : el("div", { class: "row" }, el("span", { class: "muted small", text: `${c.ai ? "Suggested clip" : "Clip"}, ${Math.round(c.end - c.start)} seconds` }), btn("keep", p.screenshot ? "Use the clip" : "Add clip", "tonal"), btn("prev", "Play"), btn("rm", "Remove")),
        c.error ? el("p", { class: "errtext", text: c.error }) : null,
        film ? el("div", { class: "acts" }, clipTime(c, "start"), el("span", { class: "muted", text: "to" }), clipTime(c, "end"), btn("rm", p.screenshot ? "Use the picture" : "Remove clip")) : null) : null,
      el("div", { class: "acts" }, sel,
        can && !film ? btn("shot", p.screenshot ? "Use the frame in the player" : "Add picture") : null,
        can && !c ? btn("clip", "Add clip") : null,
        can ? null : btn("pick", "Pick the recording to add a picture or clip"),
        p.screenshot && !film ? btn("unshot", "Remove picture") : null,
        !p.text.trim() && !asking.has(p.id) && canAsk() ? btn("ask", "Let Claude write the note") : null,
        btn("del", "Delete", "danger"))));
}
/** Claude can answer by itself: no copying and pasting. */
const canAsk = () => S.segments.length > 0 && S.settings.rProv !== "chat" && !draftBlocker();
/** Have Claude write a moment's note, and choose its section when `sort` is set. */
async function askNote(p: Point, sort: boolean) {
  const sid = S.sid;
  asking.add(p.id); renderReview();
  try {
    const prompt = momentPrompt({ title: S.title, mode: S.mode, time: p.time, quote: p.quote, note: p.text, segments: S.segments });
    const raw = S.settings.rProv === "account" ? (await P.sample!(prompt, { cache: false })).text : await viaApi(prompt);
    if (S.sid !== sid || !S.points.points.includes(p)) return;
    const got = parseMoment(raw, S.mode, p.time, S.segments), wrote = !p.text.trim() && !!got.text, move = sort && !!got.bucket;
    updatePoint(S.points, p.id, { ...(wrote ? { text: got.text, ...(got.quote ? { quote: got.quote } : {}) } : {}), ...(move ? { bucket: got.bucket } : {}), ...(wrote ? { ai: true } : {}) });
    if (!wrote && !p.text.trim()) toast("Claude heard nothing about the game there. Write the note yourself.");
    else if (move) toast(`Claude put it in ${plainLabel(got.bucket)}.`, "ok", { label: "Show it", fn: () => showMoment(p.id) });
  } catch (e) { if (S.sid === sid && !isCancel(e)) toast("Claude couldn't write the note: " + errText(e), "error"); }
  finally {
    asking.delete(p.id);
    // An empty box may still have the cursor in it, and that stops the list from being rebuilt.
    const box = document.getElementById("pt-" + p.id) as HTMLTextAreaElement | null; if (box && !box.value) box.value = p.text;
    if (S.sid === sid) changed("points", "review");
  }
}
const showMoment = (id: string) => { setTab("R"); setTimeout(() => document.querySelector(`.moment[data-id="${id}"]`)?.scrollIntoView({ block: "center" }), 50); };

/** A tiny grey copy of a picture, to tell when two show the same thing. */
async function thumb(b: Blob) {
  const bmp = await createImageBitmap(b, { resizeWidth: 32, resizeHeight: 18, resizeQuality: "medium" }), cv = document.createElement("canvas");
  cv.width = 32; cv.height = 18;
  const g = cv.getContext("2d")!; g.drawImage(bmp, 0, 0); bmp.close();
  const d = g.getImageData(0, 0, 32, 18).data, out: number[] = [];
  for (let i = 0; i < d.length; i += 4) out.push((d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10);
  return out;
}
const alike = (a: readonly number[], b: readonly number[]) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length < 3;
const noPicture = () => S.points.points.filter((p) => { const c = clipOf(p); return !p.screenshot && !(c && inPage(c)); });
let shooting = "";
/** Take the picture for every moment that has none, without moving the player. Two moments in a section never get the same picture. */
async function addPictures(quiet = false) {
  if (!canGrab() || shooting) { if (!quiet) needVideo("take pictures"); return; }
  const sid = S.sid!, file = S.file!, todo = noPicture().sort((a, b) => a.time - b.time), seen = new Map<string, number[][]>();
  if (!todo.length) return;
  shooting = sid; let added = 0, failed = 0;
  try {
    for (const p of S.points.points) if (p.screenshot) { const b = await idb.get<Blob>("shots", `${sid}/${p.screenshot}`); if (b) seen.set(p.bucket, [...(seen.get(p.bucket) ?? []), await thumb(b)]); }
    for (const [i, p] of todo.entries()) {
      if (S.sid !== sid || S.file !== file) return;
      $("picsTxt").textContent = `Taking pictures: ${i + 1} of ${todo.length}`;
      if (!S.points.points.includes(p) || p.screenshot) continue;
      const mine = seen.get(p.bucket) ?? [];
      for (const dt of [0, 4, -4]) {
        const at = p.time + dt; if (at < 0 || (S.duration && at > S.duration - 0.1)) continue;
        try {
          const { blob, time } = await grabFrame(video, file, at), t = await thumb(blob);
          if (mine.some((m) => alike(m, t))) continue;
          const name = shotName(p.id);
          if (S.sid !== sid || !S.points.points.includes(p) || p.screenshot || !(await idb.put("shots", `${sid}/${name}`, blob))) break;
          Object.assign(p, { screenshot: name, shot_time: time }); mine.push(t); seen.set(p.bucket, mine); added++;
          if (added % 4 === 0) changed("points");
          break;
        } catch { failed++; break; }
      }
    }
  } finally {
    shooting = "";
    if (S.sid === sid) {
      tried = sid; changed("points");
      if (added) toast(`Added ${added === 1 ? "1 picture" : `${added} pictures`}.`, "ok");
      else if (!quiet) toast(failed ? "Couldn't read pictures from this recording." : "The moments left look the same as ones that already have a picture.", failed ? "error" : undefined);
    }
  }
}
/** The review whose missing pictures were already looked for: the ones left look like others in their section. */
let tried = "";
/** Take the frame at `at` and keep it with the moment. */
async function addShot(p: Point, at = p.time): Promise<boolean> {
  if (!needVideo("take screenshots")) return false;
  try {
    if (!video.error && video.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(video.currentTime - at) > 0.5) {
      seek(at);
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); video.removeEventListener("seeked", done); video.removeEventListener("error", done); resolve(); };
        const timer = setTimeout(done, 2000);
        video.addEventListener("seeked", done, { once: true });
        video.addEventListener("error", done, { once: true });
      });
    }
    const { blob, time } = await grabFrame(video, S.file!, at);
    const name = shotName(p.id);
    if (!(await idb.put("shots", `${S.sid}/${name}`, blob))) throw new Error("the browser wouldn't store it");
    if (p.screenshot) { revokeShot(S.sid, p.screenshot); await idb.del("shots", `${S.sid}/${p.screenshot}`); }
    updatePoint(S.points, p.id, { screenshot: name, shot_time: time, ai: undefined });
    changed("points"); return true;
  } catch (err) { toast("Couldn't grab a screenshot: " + errText(err), "error"); return false; }
}
async function momentAction(b: HTMLElement, item: HTMLElement) {
  const id = item.dataset.id || "", p = S.points.points.find((x) => x.id === id); if (!p) return;
  const a = b.dataset.a;
  if (a === "seek") seek(p.time);
  else if (a === "del") {
    const c = clipOf(p), removed = deletePoint(S.points, id), sid = S.sid;
    if (c) S.clips = S.clips.filter((x) => x !== c);
    changed("points", "clips");
    if (removed) undoToast("Moment deleted.", () => { if (S.sid !== sid) return; S.points.points.push(removed); if (c) S.clips.push(c); changed("points", "clips"); }, async () => {
      if (removed.screenshot) { revokeShot(sid, removed.screenshot); await idb.del("shots", `${sid}/${removed.screenshot}`); }
    });
  }
  else if (a === "pick") pickVideo();
  else if (a === "clip") {
    if (!needVideo("add clips")) return;
    const at = clipAround(S.segments, p.time, S.duration || Infinity), c = addClip(at.start, at.end, { point: p.id });
    if (c) { updatePoint(S.points, id, { ai: undefined }); changed("points"); addToPage(c); }
  }
  else if (a === "shot") {
    if (await addShot(p, p.screenshot ? video.currentTime : p.time)) toast("Picture added.", "ok");
  } else if (a === "ask") void askNote(p, false);
  else if (a === "unshot") {
    if (p.screenshot) { revokeShot(S.sid, p.screenshot); await idb.del("shots", `${S.sid}/${p.screenshot}`); }
    updatePoint(S.points, id, { screenshot: null, shot_time: null });
    changed("points");
  }
}

/* ---- clips inside a section ---- */
/** Players are kept between renders, so an edit elsewhere doesn't restart them. */
const clipEls = new Map<string, HTMLVideoElement>();
function dropClipEl(id: string) { const v = clipEls.get(id); if (v) { for (const u of [v.src, v.poster]) if (u.startsWith("blob:")) URL.revokeObjectURL(u); clipEls.delete(id); } }
function clearClipEls() { for (const id of [...clipEls.keys()]) dropClipEl(id); }
function clipVideo(c: ClipItem) {
  let v = clipEls.get(c.id);
  if (!v) {
    const nv = el("video", { class: "shot", controls: true, playsinline: true, preload: "none", hidden: true, "aria-label": c.title || "Clip" });
    clipEls.set(c.id, v = nv);
    void idb.get<StoredClip>("shots", clipKey(S.sid!, c.id)).then((g) => {
      if (clipEls.get(c.id) !== nv) return;
      if (!g || g.start !== c.start || g.end !== c.end) { clipEls.delete(c.id); return; }
      nv.width = g.width; nv.height = g.height;
      if (g.poster) nv.poster = URL.createObjectURL(g.poster);
      nv.src = URL.createObjectURL(g.video); nv.hidden = false;
    });
  }
  return v;
}
/** Which section a clip shows in now ("" = the end of the page). */
const clipHome = (c: ClipItem) => S.points.points.find((p) => p.id === c.point)?.bucket ?? c.bucket ?? "";
function clipSection(c: ClipItem) {
  const sel = el("select", { "data-csec": c.id, "aria-label": "Section" }), home = clipHome(c);
  bucketOptions(sel, home); if (!home) sel.append(el("option", { value: "", text: "End of the page" })); sel.value = home;
  return sel;
}
const clipTime = (c: ClipItem, which: "start" | "end") => el("input", { type: "text", class: "time", value: fmt(c[which]), "data-time": which, inputmode: "numeric", "aria-label": which === "start" ? "Clip start" : "Clip end" });
function clipAction(c: ClipItem, a: string | undefined) {
  if (a === "seek") seek(c.start);
  else if (a === "prev") { if (!needFile("play clips")) return; seek(c.start); video.play().catch(() => {}); S.previewEnd = c.end; }
  else if (a === "keep") { const p = S.points.points.find((x) => x.id === c.point); if (p) delete p.ai; addToPage(c); }
  else if (a === "out") { c.page = false; changed("clips"); }
  else if (a === "save") void exportClip(c);
  else if (a === "rm") {
    const i = S.clips.indexOf(c);
    S.clips = S.clips.filter((x) => x !== c); changed("clips");
    undoToast("Clip deleted.", () => { S.clips.splice(Math.min(i, S.clips.length), 0, c); changed("clips"); });
  }
}
/** Name, times and section of a clip: the same fields work in the review and in the Clips tab. */
function clipField(t: EventTarget | null) {
  if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return false;
  const id = t.dataset.csec || t.closest<HTMLElement>("[data-clip]")?.dataset.clip, c = S.clips.find((x) => x.id === id); if (!c) return false;
  const which = t.dataset.time as "start" | "end" | undefined;
  if (t.dataset.csec) { if (c.point) updatePoint(S.points, c.point, { bucket: t.value, ai: undefined }); else { c.bucket = t.value; link(); } changed("clips", "points"); return true; }
  if (t.dataset.title) { c.title = t.value.trim(); changed("clips"); return true; }
  if (!which) return false;
  const at = parseClock(t.value), next = { start: c.start, end: c.end, ...(at === null ? {} : { [which]: at }) };
  if (at === null || next.end - next.start < 0.5 || next.start < 0 || (S.duration && next.end > S.duration + 0.5)) toast("Use a time like 12:34, with the start before the end.", "error");
  else {
    const was = inPage(c);
    Object.assign(c, next); if (c.status === "saved" || c.status === "error") c.status = c.ai ? "suggested" : "ready";
    dropClipEl(c.id);
    if (was) { c.page = true; if (S.file) addToPage(c); }
  }
  changed("clips");
  return true;
}

/* ---- the Add form: a note, a screenshot and a clip in one go. It opens inside a section, or
        under the video, where it asks which section. ---- */
let addAt: { where: string; time: number; quote: string } | null = null;
/** The section the person last worked in. */
let lastSec = "";
const adder = (() => {
  const time = el("input", { type: "text", class: "time", id: "addTime", inputmode: "numeric", "aria-label": "Time in the recording" });
  const to = el("select", { id: "addTo", "aria-label": "Section" });
  const quote = el("div", { class: "said" });
  const near = el("div", { class: "row near" });
  const note = el("input", { type: "text", id: "addNote", autocomplete: "off", "aria-label": "Your note" });
  const kind = (id: string, text: string) => { const r = el("input", { type: "radio", name: "addMedia", id }); return { r, l: el("label", { class: "tick" }, r, text) }; };
  const shot = kind("addShot", "Picture"), clip = kind("addClip", "Clip"), none = kind("addNone", "Just the note");
  shot.r.checked = true;
  const len = el("select", { id: "addLen", "aria-label": "Clip length" });
  const media = el("div", { class: "row", role: "group", "aria-label": "Show" }, shot.l, clip.l, none.l, len);
  const pick = el("button", { class: "btn sm", type: "button", text: "Pick the recording to add a picture or clip", onclick: () => pickVideo() });
  const root = el("form", { id: "adder", class: "adder" },
    el("div", { class: "row" }, el("label", { for: "addTime", text: "Add at" }), time, to), quote, near, note, media, pick,
    el("div", { class: "row" }, el("button", { class: "btn tonal", type: "submit", text: "Add" }), el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => closeAdder() })));
  return { root, time, to, quote, near, note, shot: shot.r, clip: clip.r, len, media, pick };
})();
function setAddTime(t: number) {
  if (!addAt) return;
  addAt.time = t; adder.time.value = fmt(t);
  addAt.quote = quoteAt(S.segments, t);
  adder.quote.textContent = ""; adder.quote.hidden = !addAt.quote;
  if (addAt.quote) adder.quote.append(el("q", { text: addAt.quote }));
  // The same thing twice is the usual slip: point at the moment that is there already.
  const near = S.points.points.filter((p) => Math.abs(p.time - t) <= 5).sort((a, b) => Math.abs(a.time - t) - Math.abs(b.time - t))[0];
  adder.near.textContent = ""; adder.near.hidden = !near;
  if (near) adder.near.append(el("span", { class: "small grow", text: `You already have this moment in ${plainLabel(near.bucket)}${near.text ? `: ${near.text}` : "."}` }),
    el("button", { class: "btn sm", type: "button", text: "Use that one", onclick: () => { closeAdder(); renderReview(); showMoment(near.id); setTimeout(() => document.getElementById("pt-" + near.id)?.focus({ preventScroll: true }), 60); } }));
}
function renderAdder() {
  if (!addAt) return;
  const can = canGrab();
  adder.media.hidden = !can; adder.pick.hidden = can; adder.len.hidden = !adder.clip.checked;
}
/** `where` = a section, or "" for under the video. */
function openAdder(where: string, time = video.currentTime || 0) {
  if (!S.sid) return;
  video.pause();
  if (!addAt) adder.note.value = "";
  addAt = { where, time, quote: "" };
  const n = adder.len.value, ask = canAsk();
  adder.note.placeholder = ask ? "What did you think? Leave it empty and Claude writes it." : "What did you think?";
  adder.len.textContent = "";
  adder.len.append(el("option", { value: 0, text: "Around what you said" }), ...S.settings.presets.map((s) => el("option", { value: s, text: `Last ${s} seconds` })), el("option", { value: -15, text: "Next 15 seconds" }));
  adder.len.value = n || "0"; if (adder.len.selectedIndex < 0) adder.len.selectedIndex = 0;
  adder.to.hidden = !!where;
  if (!where) {
    const guess = ask ? "" : lastSec || placeClips([{ start: time, end: time }], reviewBuckets(), S.points.points, S.rv)[0] || "";
    bucketOptions(adder.to, guess);
    adder.to.prepend(el("option", { value: "", text: ask ? "Claude chooses the section" : "Choose a section" })); adder.to.value = guess;
    $("markerBar").after(adder.root);
  }
  setAddTime(time); renderAdder();
  renderReview();
  adder.root.scrollIntoView({ block: "nearest" }); adder.note.focus();
}
function closeAdder() { addAt = null; adder.root.remove(); }
adder.media.addEventListener("change", renderAdder);
adder.time.addEventListener("change", () => {
  const t = parseClock(adder.time.value);
  if (t === null || !addAt || (S.duration && t > S.duration + 0.5)) { toast("Use a time like 12:34.", "error"); if (addAt) setAddTime(addAt.time); return; }
  setAddTime(t); if (S.file) seek(t);
});
adder.root.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!addAt) return;
  const { where, time, quote } = addAt, chosen = where || adder.to.value, text = adder.note.value.trim(), ask = canAsk();
  const can = canGrab(), shot = can && adder.shot.checked, clip = can && adder.clip.checked, n = +adder.len.value;
  if (!chosen && !ask) { toast("Choose a section first.", "error"); adder.to.focus(); return; }
  if (!text && !shot && !clip && !(ask && quote)) { toast("Write a note first.", "error"); adder.note.focus(); return; }
  document.querySelectorAll("#toasts .error").forEach((x) => x.remove());
  // Until Claude answers, it waits in the section that talks about that time.
  const bucket = chosen || placeClips([{ start: time, end: time }], reviewBuckets(), S.points.points, S.rv)[0] || lastSec || bucketsFor(S.mode)[0].id;
  closeAdder(); if (chosen) lastSec = chosen;
  const p = newPoint(S.points, { bucket, quote, time, text, screenshot: null, shot_time: null, mine: true });
  const r = n === 0 ? clipAround(S.segments, time, S.duration || Infinity) : n < 0 || time < 1 ? { start: time, end: time + Math.abs(n) } : { start: time - n, end: time };
  const c = clip ? addClip(r.start, r.end, { point: p.id }) : null;
  const sort = !chosen, help = ask && (sort || (!text && !!quote));
  changed("points");
  if (help) void askNote(p, sort);
  if (shot) await addShot(p);
  if (c) addToPage(c);
  if (where) showMoment(p.id); else if (!sort) toast(`Added to ${plainLabel(bucket)}.`, "ok", { label: "Show it", fn: () => showMoment(p.id) });
});
$("pinBtn").addEventListener("click", () => { if (needFile("add a moment")) openAdder(""); });

/* ---- review ---- */
const plainLabel = (b: string) => bucketLabel(b).replace(/ \(rapid\)$/, "");
/** Sections opened by hand that hold nothing yet. */
const opened = new Set<string>();
const reviewBuckets = () => sectionBuckets(S.mode, S.points.points, S.rv, S.clips.filter(inPage));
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
  for (const id of ["upPages", "dlHtml", "dlMd", "dlZip", "cpItch", "cpMd"]) $btn(id).disabled = !!xb;
  const repo = parseRepo(S.settings.repo);
  $("upPages").hidden = !repo; $("dlHtml").classList.toggle("primary", !repo);
  if (upFor !== S.sid) $("upInfo").hidden = true;
  why($("exportWhy"), xb);
  const load = pageLoad(record()), nSaved = load.n, bytes = load.pictures + webSize(load.seconds, pickStep(load.seconds, load.pictures));
  $("exportClips").textContent = nSaved ? `${nSaved === 1 ? "1 clip plays" : `${nSaved} clips play`} inside the page. It will be about ${Math.max(1, Math.round(bytes / 1e6))} MB or less.${bytes > PAGE_BIG ? ` That's slow on a phone: the clips run ${fmt(load.seconds)} in total, so shorten some or take one out.` : ""}` : S.clips.length ? "Add a clip to a moment and it plays inside the page." : "";
  const rp = RP[S.settings.rProv];
  $("draftInfo").textContent = rp.kind === "chat" ? "Free, no API key" : `With ${rp.label.split(" (")[0]}`;
}
function renderReview() {
  const set = (id: string, v: string) => { const f = $in(id); if (document.activeElement !== f) f.value = v; };
  set("gameTitle", S.title); set("event", S.event); set("whoFor", S.rv.who_for); set("score", S.rv.score); set("verdict", S.rv.verdict); set("notes", S.notes);
  document.querySelectorAll<HTMLElement>("#modeSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  $("scoreField").hidden = S.mode === "rapid";
  $("headCheck").hidden = !S.rv.ai_head;
  $("signCard").hidden = !Object.keys(S.rv.sections).length && !S.points.points.length;
  renderCover(); renderSignoff(); renderRead(); renderSlug();
  const list = $("secList"), active = document.activeElement;
  const buckets = [...reviewBuckets(), ...[...opened].filter((b) => !reviewBuckets().includes(b))];
  renderAddSec(buckets);
  if (active instanceof HTMLTextAreaElement && list.contains(active)) { renderReviewButtons(); renderDraftBanner(buckets); return; } // don't rebuild under the cursor
  const typing = active instanceof HTMLElement && adder.root.contains(active) && list.contains(active) ? active : null;
  list.textContent = "";
  if (!buckets.length && S.busy === "draft") { list.append(skeleton(4)); return; }
  if (!buckets.length) {
    list.append(el("div", { class: "emptynote", text: S.segments.length ? "Claude writes the first draft. Then you edit it here." : "Your review appears here once there is a transcript." }));
  }
  for (const b of buckets) {
    const s = S.rv.sections[b], draft = !!(s?.draft && s.prose.trim()), pts = S.points.points.filter((p) => p.bucket === b).sort((x, y) => x.time - y.time), aiPts = pts.some((p) => p.ai);
    const todo = draft || aiPts;
    list.append(el("section", { class: "sec-item" + (todo ? " todo" : ""), "data-b": b },
      el("div", { class: "hd" },
        el("h3", { text: plainLabel(b) }),
        todo ? el("button", { class: "btn sm tonal", type: "button", "data-a": "sign", text: "Looks right", "aria-label": `${plainLabel(b)} looks right` }) : s?.prose.trim() ? el("span", { class: "checked", text: "Checked" }) : null),
      el("div", { class: "sec-body" },
        el("textarea", { class: "prose", "data-sec": b, id: "sec-" + b, rows: 2, "aria-label": plainLabel(b), placeholder: "Write this section" }, s?.prose || ""),
        pts.length ? el("div", { class: "moments" }, pts.map(momentEl)) : null,
        addAt?.where === b ? adder.root : el("button", { class: "btn sm addhere", type: "button", "data-a": "add", text: "Add a moment" }))));
  }
  renderDraftBanner(buckets);
  renderReviewButtons();
  renderCounts();
  growAll();
  typing?.focus();
}
/* ---- the picture at the top of the page ---- */
let coverOpen = false;
async function setCover(b: Blob, from = "") {
  const sid = S.sid!, name = `shot-cover-${Date.now()}.jpg`, old = S.rv.cover;
  if (!(await idb.put("shots", `${sid}/${name}`, b))) { toast("The browser wouldn't store that picture.", "error"); return; }
  if (S.sid !== sid) return;
  S.rv.cover = name; if (from) S.rv.cover_from = from; else delete S.rv.cover_from;
  coverOpen = false; changed("review");
  if (old) { revokeShot(sid, old); await idb.del("shots", `${sid}/${old}`); }
}
function renderCover() {
  const box = $("coverBox"), has = S.rv.cover, pics = S.points.points.filter((p) => p.screenshot).sort((a, b) => a.time - b.time);
  const btn = (text: string, fn: () => void, cls = "") => el("button", { class: `btn sm ${cls}`, type: "button", text, onclick: fn });
  box.textContent = "";
  if (has) { const img = el("img", { class: "coverpic", alt: "Picture at the top of the page" }) as HTMLImageElement; box.append(img); void shotUrl(has).then((u) => { if (u) img.src = u; }); }
  if (!coverOpen) {
    box.append(el("div", { class: "row" }, btn(has ? "Change the header picture" : "Add a header picture", () => { coverOpen = true; renderCover(); }),
      has ? btn("Remove", () => { const was = { cover: S.rv.cover, cover_from: S.rv.cover_from }; delete S.rv.cover; delete S.rv.cover_from; changed("review"); undoToast("Header picture removed.", () => { Object.assign(S.rv, was); changed("review"); }); }) : el("span", { class: "muted small", text: "The title screen works well." })));
    return;
  }
  box.append(el("div", { class: "row" },
    canGrab() ? btn("Use the frame in the player", () => void (async () => { try { await setCover((await grabFrame(video, S.file!, video.currentTime)).blob); } catch (e) { toast("Couldn't take that picture: " + errText(e), "error"); } })(), "tonal") : null,
    btn("Choose a picture file", () => $("coverIn").click()), btn("Cancel", () => { coverOpen = false; renderCover(); })));
  if (pics.length) box.append(el("div", { class: "coverpick" }, pics.map((p) => {
    const img = el("img", { alt: "" }) as HTMLImageElement; void shotUrl(p.screenshot!).then((u) => { if (u) img.src = u; });
    return el("button", { type: "button", "aria-label": `Use the picture at ${fmt(p.time)}${p.text ? `: ${p.text}` : ""}`, onclick: () => void idb.get<Blob>("shots", `${S.sid}/${p.screenshot}`).then((b) => { if (b) void setCover(b, p.id); }) }, img);
  })));
}
$("coverIn").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement, f = input.files?.[0]; input.value = ""; if (!f) return;
  try {
    // Straight from a camera or an art folder it can be huge. 1920 wide is plenty for the page.
    const bmp = await createImageBitmap(f), k = Math.min(1, 1920 / bmp.width), cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext("2d")!.drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close();
    const b = await new Promise<Blob | null>((r) => cv.toBlob(r, "image/jpeg", 0.9)); if (!b) throw new Error("it couldn't be saved");
    await setCover(b);
  } catch { toast("That file isn't a picture this browser can read.", "error"); }
});

/* ---- the signoff: a face for each mark ---- */
function drawMark(id: string) {
  const s = S.rv.signoff ?? {}, box = document.querySelector<HTMLElement>(`.mark[data-m="${id}"]`); if (!box) return;
  if (id === "challenge") { const c = CHALLENGES.find(([k]) => k === s.challenge); box.classList.toggle("off", !c); box.querySelector(".tile")!.innerHTML = challengeTile(c?.[1] ?? "INT."); return; }
  const n = s[id as "fun"]; box.classList.toggle("off", !n);
  box.querySelector(".tile")!.innerHTML = face(n ? mood(n) : 3); box.querySelector("output")!.textContent = n ? n.toFixed(1) : "Not marked";
}
function renderSignoff() {
  const list = $("marks"); if (list.contains(document.activeElement)) return;
  const s = S.rv.signoff ?? {};
  list.replaceChildren(...MARKS.map(([id, label]) => el("div", { class: "mark", "data-m": id }, el("label", { for: "mk-" + id, text: label }), el("div", { class: "tile" }), el("output", { for: "mk-" + id }),
    el("input", { type: "range", id: "mk-" + id, min: 0, max: 5, step: 0.5, value: s[id] ?? 0 }))),
    el("div", { class: "mark", "data-m": "challenge" }, el("label", { for: "mk-challenge", text: "Challenge" }), el("div", { class: "tile" }),
      el("select", { id: "mk-challenge" }, el("option", { value: "", text: "Not marked" }), CHALLENGES.map(([v, , t]) => el("option", { value: v, text: t, selected: s.challenge === v })))));
  for (const id of [...MARKS.map(([k]) => k), "challenge"]) drawMark(id);
}
$("marks").addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement, id = t.id.slice(3);
  S.rv.signoff = parseSignoff({ ...S.rv.signoff, [id]: t.value }); if (!Object.keys(S.rv.signoff).length) delete S.rv.signoff;
  drawMark(id); schedulePersist();
});

/* ---- the last read: Claude suggests, the reviewer decides ---- */
interface Read { say: string; list: Suggestion[]; used: number }
const reads = new Map<string, Read>();
let reading: { sid: string; stop: AbortController } | null = null;
const readInput = (): ReadInput => ({
  title: S.title, mode: S.mode, review: S.rv, points: S.points.points, buckets: reviewBuckets(), segments: S.segments, known: S.settings.known, canTrim: !!S.file && !audioOnly(),
  clips: S.clips.filter(inPage).map((c) => ({ id: c.id, point: c.point, start: c.start, end: c.end })),
});
function applyRead(raw: string) {
  const got = parseRead(raw, readInput());
  reads.set(S.sid!, { say: got.say, list: got.list, used: 0 }); renderRead();
  setTab("R"); $("readCard").scrollIntoView({ block: "start" });
}
async function askLimit(max = 240000) {
  if (S.settings.rProv === "account") try { max = Math.floor(((await P.sample!.limits()).maxPromptBytes || max) * 0.9); } catch { /* the usual size */ }
  return max;
}
async function readOver() {
  const sid = S.sid!; if (reading?.sid === sid) return;
  reading?.stop.abort();
  if (S.settings.rProv === "chat") return showChat("read");
  const stop = new AbortController(), job = reading = { sid, stop }; renderRead();
  try {
    const prompt = readPrompt(readInput(), await askLimit()), raw = S.settings.rProv === "account" ? await viaAccount(prompt, () => {}, stop.signal) : await viaApi(prompt);
    if (reading !== job || S.sid !== sid) return;
    applyRead(raw);
  } catch (e) {
    if (reading !== job || isCancel(e)) return;
    toast((e as { code?: unknown })?.code === "rate_limited" ? "You've hit your Claude usage limit for now. Try again later." : "Claude couldn't read it over: " + errText(e), "error");
  } finally { if (reading === job) reading = null; renderRead(); }
}
/** Write a suggestion's words into the review. The "check this" marks stay as they were. */
function setText(where: string, v: string) {
  const [kind, id] = where.split(/:(.*)/s);
  if (where === "verdict" || where === "who_for") S.rv[where] = v;
  else if (kind === "section") { if (v) S.rv.sections[id] = { prose: v, draft: S.rv.sections[id]?.draft ?? false, edited: true }; else delete S.rv.sections[id]; }
  else updatePoint(S.points, id, kind === "note" ? { text: v } : { quote: v });
}
const recut = (c: ClipItem, start: number, end: number) => { Object.assign(c, { start, end }); if (c.status === "saved" || c.status === "error") c.status = c.ai ? "suggested" : "ready"; dropClipEl(c.id); c.page = true; addToPage(c); };
/** Do one suggestion. Returns how to take it back, or null when it doesn't fit any more. */
async function useSuggestion(s: Suggestion): Promise<(() => void) | null> {
  if (s.kind === "text") {
    const was = textAt(s.where, S.rv, S.points.points), now = was === null ? null : useEdit(was, s.find, s.to);
    if (was === null || now === null) return null;
    setText(s.where, now);
    return () => { if ((textAt(s.where, S.rv, S.points.points) ?? "") === now) setText(s.where, was); };
  }
  if (s.kind === "trim") {
    const c = S.clips.find((x) => x.id === s.clip); if (!c || !S.file) return null;
    const { start, end } = c; recut(c, s.start, s.end);
    return () => { if (S.clips.includes(c)) recut(c, start, end); };
  }
  if (s.kind === "tip") return null;
  if (s.kind === "fix") return fixLines(S.segments, s).length ? fixWords([s]) : null;
  if (s.kind === "add") {
    // The words may have been corrected a moment ago.
    const quote = S.segments.some((g) => g.s === s.time) ? groundPoint(s.time, s.quote, S.segments, 1)?.quote ?? s.quote : s.quote;
    const p = newPoint(S.points, { bucket: s.bucket, time: s.time, quote, text: s.text, screenshot: null, shot_time: null }); p.mine = true; tried = "";
    void addPictures(true);
    return () => void deletePoint(S.points, p.id);
  }
  const p = S.points.points.find((x) => x.id === s.point); if (!p) return null;
  if (s.kind === "move") { const was = p.bucket; updatePoint(S.points, p.id, { bucket: s.to }); return () => updatePoint(S.points, p.id, { bucket: was }); }
  if (s.kind === "drop") {
    // The picture stays stored until the review is opened again, so taking this back is complete.
    const c = clipOf(p); deletePoint(S.points, p.id); if (c) S.clips = S.clips.filter((x) => x !== c);
    return () => { S.points.points.push(p); if (c) S.clips.push(c); };
  }
  const b = p.screenshot && await idb.get<Blob>("shots", `${S.sid}/${p.screenshot}`); if (!b || S.rv.cover) return null;
  await setCover(b, p.id); const name = S.rv.cover;
  return () => { if (S.rv.cover === name) { delete S.rv.cover; delete S.rv.cover_from; } };
}
async function useSuggestions(list: readonly Suggestion[]) {
  const sid = S.sid!, r = reads.get(sid); if (!r) return;
  const back: (() => void)[] = [], done: Suggestion[] = [], was = [...r.list];
  for (const s of list) { const undo = await useSuggestion(s); if (undo) { back.push(undo); done.push(s); } }
  if (S.sid !== sid) return;
  r.list = r.list.filter((s) => !list.includes(s)); r.used += done.length;
  changed("review", "points", "clips");
  if (!done.length) { toast("That text has changed since, so the suggestion no longer fits."); return; }
  undoToast(done.length === 1 ? "Changed." : `Made ${done.length} changes.`, () => {
    if (S.sid !== sid) return;
    back.reverse().forEach((f) => f()); r.list = was; r.used -= done.length; changed("review", "points", "clips");
  });
}
function suggestionEl(s: Suggestion) {
  const point = "point" in s ? s.point : s.kind === "text" && /^(note|quote):/.test(s.where) ? s.where.slice(s.where.indexOf(":") + 1) : s.kind === "trim" ? S.clips.find((c) => c.id === s.clip)?.point : undefined;
  const p = S.points.points.find((x) => x.id === point), home = p ? plainLabel(p.bucket) : "";
  const line = s.kind === "fix" ? S.segments[fixLines(S.segments, s)[0]] : undefined, at = s.kind === "add" ? s.time : line?.s;
  const place = s.kind === "tip" ? "For you to decide" : s.kind === "fix" ? "Misheard" : s.kind === "add" ? `Left out of ${plainLabel(s.bucket)}` : s.kind !== "text" ? home || "Clip" : s.where === "verdict" ? "Verdict line" : s.where === "who_for" ? "Who it's for" : s.where.startsWith("section:") ? plainLabel(s.where.slice(8)) : `${home}, ${s.where.startsWith("quote:") ? "your words" : clipOf(p!) ? "under the clip" : p!.screenshot ? "under the picture" : "moment"}`;
  const about = p ? `“${(p.text || p.quote || fmt(p.time)).slice(0, 90)}”` : "";
  const change = s.kind === "text" ? [s.find, s.to] : line && s.kind === "fix" ? [line.t, fixText(line.t, s)] : null;
  const body = change ? el("p", { class: "diff" }, diffWords(change[0], change[1]).map((d) => (d.op === "same" ? d.text : el(d.op === "del" ? "del" : "ins", { text: d.text }))))
    : s.kind === "tip" || s.kind === "text" || s.kind === "fix" ? null
      : s.kind === "add" ? el("p", { class: "diff" }, el("ins", { text: s.text }), el("q", { text: s.quote }))
      : el("p", { text: s.kind === "move" ? `Move ${about} to ${plainLabel(s.to)}.` : s.kind === "drop" ? `Take ${about} off the page.` : s.kind === "cover" ? `Use the picture of ${about} at the top of the page.` : (() => { const c = S.clips.find((x) => x.id === s.clip)!; return `Cut the clip from ${Math.round(c.end - c.start)} to ${Math.round(s.end - s.start)} seconds: ${fmt(s.start)} to ${fmt(s.end)}.`; })() });
  const pic = p?.screenshot && (s.kind === "drop" || s.kind === "cover" || s.kind === "move") ? el("img", { alt: "" }) as HTMLImageElement : null;
  if (pic) void shotUrl(p!.screenshot!).then((u) => { if (u) pic.src = u; });
  const next = (e: Event) => { const li = (e.currentTarget as HTMLElement).closest("li"), i = [...$("readList").children].indexOf(li!); setTimeout(() => { const f = $("readList").children[Math.min(i, $("readList").children.length - 1)]?.querySelector<HTMLElement>("button") ?? $("readBtn"); f.focus({ preventScroll: true }); }, 60); };
  const btn = (text: string, cls: string, fn: () => void) => el("button", { class: `btn sm ${cls}`, type: "button", text, onclick: (e: Event) => { next(e); fn(); } });
  const skip = () => { const r = reads.get(S.sid!); if (r) r.list = r.list.filter((x) => x !== s); renderRead(); };
  return el("li", { class: s.kind }, el("div", { class: "place", text: place }), pic, body, s.why ? el("p", { class: s.kind === "tip" ? "" : "muted small", text: s.why }) : null,
    el("div", { class: "row" }, s.kind === "tip" ? btn("Done", "", skip) : [btn(s.kind === "add" ? "Add it" : "Use it", "tonal", () => void useSuggestions([s])), btn("Skip", "", skip)],
      s.kind === "tip" ? null : at !== undefined ? (S.file ? el("button", { class: "btn sm", type: "button", text: `Listen at ${fmt(at)}`, onclick: () => listen(at) }) : null) : el("button", { class: "btn sm", type: "button", text: "Show me", onclick: () => {
        if (p) return showMoment(p.id);
        const t = s.kind === "text" && s.where.startsWith("section:") ? $("sec-" + s.where.slice(8)) : $(s.kind === "text" && s.where === "who_for" ? "whoFor" : "verdict");
        t.scrollIntoView({ block: "center" }); t.focus({ preventScroll: true });
      } })));
}
function renderRead() {
  const card = $("readCard"), sid = S.sid!, busy = reading?.sid === sid, chat = S.settings.rProv === "chat", block = aiBlocker(() => showChat("read"));
  card.hidden = !Object.values(S.rv.sections).some((s) => s.prose.trim()); if (card.hidden) return;
  const r = reads.get(sid);
  // Words that changed since, a moment that is gone, a picture already at the top: those suggestions are over.
  if (r) r.list = r.list.filter((s) => (s.kind === "text" ? !!textAt(s.where, S.rv, S.points.points)?.includes(s.find) : s.kind === "trim" ? S.clips.some((c) => c.id === s.clip && inPage(c) && c.end - c.start > s.end - s.start) : s.kind === "tip" ? true : s.kind === "fix" ? fixLines(S.segments, s).length > 0 : s.kind === "add" ? !S.points.points.some((p) => Math.abs(p.time - s.time) < 4) : S.points.points.some((p) => p.id === s.point && !(s.kind === "move" && p.bucket === s.to)) && !(s.kind === "cover" && S.rv.cover)));
  $btn("readBtn").disabled = busy || !!block; $("readBtn").textContent = busy ? "Reading your page…" : r ? "Read it again" : chat ? "Read it over with Claude" : "Have Claude read it over";
  $("readStop").hidden = !busy; why($("readWhy"), block?.[0], block?.[1], block?.[2]);
  const real = r?.list.filter((s) => s.kind !== "tip") ?? [];
  $("readAll").hidden = busy || real.length < 2; $("readAll").textContent = `Use all ${real.length}`;
  $("readSay").hidden = !r && !busy; $("readSay").textContent = busy || !r ? "This takes a minute or so. You can keep working." : [r.say, r.list.length ? "" : r.used ? "That's everything." : "No changes suggested."].filter(Boolean).join(" ");
  $("readList").replaceChildren(...(busy ? [el("li", { class: "wait" }, skeleton(3))] : (r?.list ?? []).map(suggestionEl)));
}
$("readBtn").addEventListener("click", () => void readOver());
$("readStop").addEventListener("click", () => { reading?.stop.abort(); reading = null; renderRead(); });
$("readAll").addEventListener("click", () => void useSuggestions((reads.get(S.sid!)?.list ?? []).filter((s) => s.kind !== "tip")));

/* ---- the page's address ---- */
function renderSlug() {
  const repo = parseRepo(S.settings.repo), base = repo ? repoSite(repo) : normalizeSiteBase(S.settings.site), f = $in("pageSlug");
  $("slugRow").hidden = !base; $("slugBase").textContent = base.replace("https://", "") + "/";
  if (document.activeElement !== f) f.value = S.rv.slug || slugify(S.title);
}
/** Give the review a new address. The old one keeps working: it sends people to the new one. */
function moveSlug(next: string) {
  const old = S.rv.slug, link = (t: string) => t.replaceAll(`/${old}/`, `/${next}/`);
  if (next === old) return;
  if (old && (S.rv.publish_state !== "draft" || S.rv.url)) S.rv.was = [...new Set([...(S.rv.was ?? []), old])];
  if (S.rv.was) { S.rv.was = S.rv.was.filter((x) => x !== next); if (!S.rv.was.length) delete S.rv.was; }
  if (old) { S.rv.url = ""; S.rv.itch_comment = link(S.rv.itch_comment); }
  S.rv.slug = next;
}
$("pageSlug").addEventListener("change", () => {
  const f = $in("pageSlug"), next = f.value.trim() ? slugify(f.value) : "";
  if (!next) { renderSlug(); return; }
  if (sessionsCache.some((r) => r.id !== S.sid && r.review?.slug === next)) { toast("Another review has that address.", "error"); f.value = S.rv.slug || slugify(S.title); return; }
  const moved = !!S.rv.slug && S.rv.publish_state !== "draft" && next !== S.rv.slug;
  moveSlug(next); f.value = next; $("upInfo").hidden = true; changed("review");
  if (moved) toast("Address changed. Upload the review to move it. The old link will still work.", "ok");
});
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
  const bare = noPicture().length, sug = S.clips.filter((c) => c.point && c.status === "suggested" && !inPage(c)).length, can = canGrab();
  $("picsRow").hidden = !buckets.length || !(shooting === S.sid || (can && ((bare && tried !== S.sid) || sug)));
  $("picsBtn").hidden = !!shooting || !bare || tried === S.sid; $("picsBtn").textContent = `Add ${bare === 1 ? "1 picture" : `${bare} pictures`}`;
  $("clipsBtn").hidden = !!shooting || !sug; $("clipsBtn").textContent = `Add ${sug === 1 ? "1 clip" : `${sug} clips`}`;
  if (!shooting) $("picsTxt").textContent = `${[bare && tried !== S.sid ? `${bare} ${bare === 1 ? "moment has" : "moments have"} no picture.` : "", sug ? `Claude suggests ${sug === 1 ? "1 clip" : `${sug} clips`}.` : ""].filter(Boolean).join(" ")}`;
  $("draftBannerTxt").textContent = `${d} ${d === 1 ? "part" : "parts"} left to check. Click any text to change it.`;
}
$("secList").addEventListener("input", (e) => {
  if (!(e.target instanceof HTMLTextAreaElement)) return;
  grow(e.target);
  const pid = e.target.dataset.t; if (pid) { updatePoint(S.points, pid, { text: e.target.value, ai: undefined }); schedulePersist(); renderCounts(); return; }
  const qid = e.target.dataset.q; if (qid) { e.target.classList.toggle("none", !e.target.value.trim()); updatePoint(S.points, qid, { quote: e.target.value, ai: undefined }); schedulePersist(); renderCounts(); return; }
  const b = e.target.dataset.sec; if (!b) return;
  const cur = S.rv.sections[b];
  S.rv.sections[b] = { prose: e.target.value, draft: cur ? cur.draft : false, edited: true };
  if (!e.target.value.trim()) delete S.rv.sections[b];
  schedulePersist(); renderReviewButtons(); renderDraftBanner(reviewBuckets()); renderCounts();
});
// Rebuild once focus has left the review. Moving to a button inside it must not replace that button mid-click.
$("secList").addEventListener("focusout", () => setTimeout(() => { if (!$("secList").contains(document.activeElement)) renderReview(); }, 0));
$("secList").addEventListener("focusin", (e) => { const b = (e.target as Element).closest<HTMLElement>(".sec-item")?.dataset.b; if (b) lastSec = b; });
$("secList").addEventListener("change", (e) => {
  if (clipField(e.target) || !(e.target instanceof HTMLSelectElement)) return;
  const id = e.target.dataset.b; if (id) { e.target.focus(); updatePoint(S.points, id, { bucket: e.target.value, ai: undefined }); changed("points", "review", "clips"); }
});
$("secList").addEventListener("click", (e) => {
  const btn = (e.target as Element).closest<HTMLElement>("button[data-a]"); if (!btn) return;
  const sc = btn.closest<HTMLElement>(".sclip"); if (sc) { const c = S.clips.find((x) => x.id === sc.dataset.clip); if (c) clipAction(c, btn.dataset.a); return; }
  const mo = btn.closest<HTMLElement>(".moment"); if (mo) { void momentAction(btn, mo); return; }
  const item = btn.closest<HTMLElement>(".sec-item"); if (!item) return;
  const b = item.dataset.b || "";
  if (btn.dataset.a === "add") { openAdder(b); return; }
  if (S.rv.sections[b]) S.rv.sections[b].draft = false;
  for (const p of S.points.points) if (p.bucket === b) delete p.ai;
  changed("review", "points");
});
$("picsBtn").addEventListener("click", () => void addPictures());
$("clipsBtn").addEventListener("click", () => {
  if (!needVideo("add clips")) return;
  for (const c of S.clips.filter((x) => x.point && x.status === "suggested" && !inPage(x))) clipAction(c, "keep");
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
$("modeSeg").addEventListener("click", (e) => { const b = (e.target as Element).closest<HTMLElement>("button[data-mode]"); if (!b) return; S.mode = b.dataset.mode as Mode; closeAdder(); changed("review", "points"); });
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
interface PageFonts { font?: string; display?: string }
const fontUrls = new Map<string, Promise<string | undefined>>();
const fontData = (url: string) => {
  let got = fontUrls.get(url);
  if (!got) fontUrls.set(url, got = url.startsWith("data:") ? Promise.resolve(url) : fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error("no font")))).then(blobToDataUrl).catch(() => { fontUrls.delete(url); return undefined; }));
  return got;
};
/** The page's fonts as data URLs, so the page needs no other file. */
const pageFonts = async (): Promise<PageFonts> => { const [font, display] = await Promise.all([fontData(literata), fontData(archivo)]); return { font, display }; };
function pageFor(rec: SessionRecord, shotUrlFn: (name: string) => string | null, clips: readonly PageClip[], fonts: PageFonts) {
  return renderPage({ title: rec.title, event: rec.event, mode: rec.mode === "rapid" ? "rapid" : "full", review: parseReview(JSON.stringify(rec.review)), points: (rec.points || emptyPoints()).points, shotUrl: shotUrlFn, clips, ...fonts, slug: rec.review.slug, saved: new Date().toISOString(), fromGame: (p) => quoteIsGame(p, rec.segments || []), date: rec.date || new Date().toISOString() });
}
/** Every saved clip of a review, ready for its page. `url` says where each file will be. */
/** What is on the page: its clips in seconds, and roughly what its pictures weigh. */
function pageLoad(rec: SessionRecord) {
  const clips = (rec.clips || []).filter(inPage), shown = new Set(clips.map((c) => c.point));
  const pics = clips.length + (rec.review?.cover ? 2 : 0) + (rec.points?.points || []).filter((p) => p.screenshot && !shown.has(p.id)).length;
  return { n: clips.length, seconds: clips.reduce((s, c) => s + c.end - c.start, 0), pictures: pics * 110_000 };
}
/** `small` = make the web copies. Without it (the preview) the copies that exist are used. */
async function pageClips(rec: SessionRecord, url: (b: Blob, name: string) => string | Promise<string>, max = Infinity, small = true) {
  const clips: PageClip[] = []; let missing = 0;
  const all = [...(rec.clips || [])].filter(inPage).sort((a, b) => a.start - b.start), load = pageLoad(rec);
  let had = -1;
  for (const c of all) { const w = (await idb.get<StoredClip>("shots", clipKey(rec.id, c.id)))?.web; if (w) { had = w.step; break; } }
  const step = pickStep(load.seconds, load.pictures, had);
  for (const [i, c] of all.entries()) {
    let got = await idb.get<StoredClip>("shots", clipKey(rec.id, c.id));
    if (got && (got.start !== c.start || got.end !== c.end)) got = undefined;
    // Saved before the app kept copies, or on another computer: cut it again if the recording is open.
    if (!got && rec.id === S.sid && S.file && !audioOnly()) {
      try {
        const keep = S.tracks.length ? keepTracks(c.audio || S.settings.clipAudio, S.tracks, S.roles) : null;
        got = await keepForPage(rec.id, c, new Blob([await cutClip(S.file, c, keep, false)], { type: "video/mp4" }));
      } catch { /* counted below */ }
    }
    if (!got) { missing++; continue; }
    if (small && got.web?.step !== step) {
      const say = (p: number) => { if (exportBtn) $btn(exportBtn).textContent = `Making clip ${i + 1} of ${all.length} smaller… ${Math.round(p * 100)}%`; };
      say(0);
      const web = (await webCopy(got.video, step, say)) ?? { video: got.video, width: got.width, height: got.height };
      got = { ...got, web: { step, ...web } };
      await idb.put("shots", clipKey(rec.id, c.id), got); // kept, so the next upload is quick and sends nothing twice
    }
    if (got.web) got = { ...got, ...got.web };
    if (got.video.size > max) { const { video, width, height } = await pageCopy(got.video, max); got = { ...got, video, width, height }; }
    const n = clips.length + 1, p = rec.points?.points.find((x) => x.id === c.point);
    clips.push({ start: c.start, end: c.end, title: c.title || p?.text || "", bucket: p?.bucket ?? c.bucket, point: p?.id, width: got.width, height: got.height,
      src: await url(got.video, `clip-${n}.${got.video.type.includes("webm") ? "webm" : "mp4"}`), poster: got.poster && await url(await webPicture(got.poster), `clip-${n}.jpg`) });
  }
  return { clips, missing };
}
/** Run an export or the preview, one at a time. Clips still being saved finish first. */
let exporting = false;
let exportBtn = "";
async function withClips(btn: string, fn: () => Promise<number>) {
  if (exporting) return;
  exporting = true; exportBtn = btn;
  const b = $btn(btn), was = b.textContent;
  const slow = setTimeout(() => { b.textContent = "Getting it ready…"; }, 400);
  try {
    await clipQueue;
    const missing = await fn();
    if (missing) toast(`${missing === 1 ? "1 clip isn't" : `${missing} clips aren't`} in the page. Pick the recording, then try again.`, "error", S.file ? null : { label: "Pick the recording", fn: pickVideo });
  } catch (e) { toast("Couldn't make the page: " + errText(e), "error"); }
  finally { clearTimeout(slow); b.textContent = was; exporting = false; exportBtn = ""; }
}
/** Every picture of a review: its moments' and the one at the top. */
const shotNames = (rec: SessionRecord) => [rec.review?.cover, ...(rec.points?.points || []).map((p) => p.screenshot)].filter((n): n is string => !!n);
async function shotsDataUrls(rec: SessionRecord) {
  const map = new Map<string, string>();
  for (const n of shotNames(rec)) { const b = await idb.get<Blob>("shots", `${rec.id}/${n}`); if (b) map.set(n, await blobToDataUrl(await webPicture(b, n === rec.review?.cover))); }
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
  return reviewMarkdown(rec.title, review.verdict, review.who_for, mode === "full" ? review.score : "", secs, { kicker, shotPath: shotPath ?? undefined, cover: review.cover, marks: signoffText(review.signoff ?? {}) });
}
async function markExported() {
  await ensureSlug();
  if (S.rv.publish_state === "draft") S.rv.publish_state = "exported";
  await persistNow();
  renderLibrary();
}
let pvUrls: string[] = [];
function closePreview() {
  $("preview").hidden = true;
  $<HTMLIFrameElement>("pvFrame").srcdoc = "";
  pvUrls.forEach((u) => URL.revokeObjectURL(u)); pvUrls = [];
}
$("pvBtn").addEventListener("click", () => withClips("pvBtn", async () => {
  const rec = record(), shots = await shotsDataUrls(rec);
  const { clips, missing } = await pageClips(rec, (b) => { const u = URL.createObjectURL(b); pvUrls.push(u); return u; }, Infinity, false);
  $<HTMLIFrameElement>("pvFrame").srcdoc = pageFor(rec, (n) => shots.get(n) || null, clips, await pageFonts())
    .replace("<head>", '<head><base href="about:srcdoc">'); // keeps "Jump to a section" inside the preview
  $("preview").hidden = false; $("pvClose").focus();
  return missing;
}));
$("pvClose").addEventListener("click", closePreview);
$("dlHtml").addEventListener("click", () => {
  if (exportBlocker()) return;
  void withClips("dlHtml", async () => {
    await markExported();
    const rec = record(), shots = await shotsDataUrls(rec), { clips, missing } = await pageClips(rec, blobToDataUrl);
    await saveOut(`${rec.review.slug}.html`, pageFor(rec, (n) => shots.get(n) || null, clips, await pageFonts()), "text/html");
    return missing;
  });
});
$("dlZip").addEventListener("click", () => {
  if (exportBlocker()) return;
  void withClips("dlZip", async () => {
    await markExported();
    const all = await allSessions(), fonts = await pageFonts();
    const recs = all.filter((r) => r.id === S.sid || (r.review?.publish_state && r.review.publish_state !== "draft" && r.review.slug));
    if (!recs.some((r) => r.id === S.sid)) recs.push(record());
    const files: ZipEntry[] = []; let entries: ReturnType<typeof upsertEntry> = [], missing = 0;
    for (const r of recs) {
      const rec = r.id === S.sid ? record() : r;
      const sl = rec.review.slug;
      const got = await pageClips(rec, async (b, name) => { files.push({ name: `${sl}/clips/${name}`, data: new Uint8Array(await b.arrayBuffer()) }); return `clips/${name}`; });
      if (rec.id === S.sid) missing = got.missing;
      const names = new Map<string, string>(), shot = (n: string) => names.get(n) ?? null;
      for (const n of shotNames(rec)) {
        const b = await idb.get<Blob>("shots", `${rec.id}/${n}`);
        if (!b) continue;
        const pic = await webPicture(b, n === rec.review?.cover), name = pic.type === "image/webp" ? n.replace(/\.\w+$/, ".webp") : n;
        names.set(n, `shots/${name}`); files.push({ name: `${sl}/shots/${name}`, data: new Uint8Array(await pic.arrayBuffer()) });
      }
      files.push({ name: `${sl}/index.html`, data: pageFor(rec, shot, got.clips, fonts) });
      files.push({ name: `${sl}/review.md`, data: mdFor(rec, shot) });
      entries = upsertEntry(entries, { slug: sl, session_id: rec.id, title: rec.title || "Untitled", date: rec.date || "", mode: rec.mode === "rapid" ? "rapid" : "full" });
    }
    files.unshift({ name: "index.html", data: renderIndex(entries, fonts.font, fonts.display) });
    await saveOut("review-site.zip", new Blob([zip(files) as unknown as BlobPart], { type: "application/zip" }), "application/zip");
    if (!missing) toast(`Saved ${entries.length} review${entries.length === 1 ? "" : "s"}. Upload the folder to any website host.`);
    return missing;
  });
});
$("cpItch").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  const repo = parseRepo(S.settings.repo), site = normalizeSiteBase(S.settings.site) || (repo ? repoSite(repo) : "");
  const text = itchComment({ hook: hookLine(S.rv, S.points.points, S.mode), verdict: S.rv.verdict, url: site ? reviewUrl(site, S.rv.slug) : "" });
  S.rv.itch_comment = text; schedulePersist();
  copyText(text);
});
$("cpMd").addEventListener("click", () => {
  if (exportBlocker()) return;
  copyText(mdFor(record(), null));
});
/* ---- Upload to GitHub Pages ---- */
/** The review whose upload result is on screen. */
let upFor: string | null = null;
/** The page as one file of at most `limit` bytes. Clips get smaller only when they have to. */
/** The page with its clips and pictures as files of their own, for uploading with Git. */
async function pageFiles() {
  const rec = record(), slug = S.rv.slug, files = new Map<string, Blob>(), shots = new Map<string, string>();
  const put = async (kind: "clip" | "picture" | "font", b: Blob) => { const path = `${slug}/${await mediaName(kind, b)}`; files.set(path, b); return path; };
  const { clips, missing } = await pageClips(rec, (b, name) => put(name.endsWith(".jpg") ? "picture" : "clip", b));
  for (const n of shotNames(rec)) { const b = await idb.get<Blob>("shots", `${rec.id}/${n}`); if (b) shots.set(n, await put("picture", await webPicture(b, n === rec.review?.cover))); }
  const putFont = async (data?: string) => data && await put("font", new Blob([Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (c) => c.charCodeAt(0))], { type: "font/woff2" }));
  const face = await pageFonts(), fonts = { font: await putFont(face.font), display: await putFont(face.display) };
  const html = pageFor(rec, (n) => shots.get(n) || null, clips, fonts);
  for (const path of files.keys()) if (!html.includes(`"${path}"`)) files.delete(path); // a picture whose moment shows a clip
  files.set(`${slug}.html`, new Blob([html], { type: "text/html" }));
  return { files, missing };
}
async function pageWithin(limit: number) {
  const rec = record(), shots = await shotsDataUrls(rec), fonts = await pageFonts();
  const make = async (max?: number) => { const got = await pageClips(rec, blobToDataUrl, max); return { ...got, html: pageFor(rec, (n) => shots.get(n) || null, got.clips, fonts) }; };
  let page = await make();
  if (new Blob([page.html]).size > limit) {
    const b64 = page.clips.map((c) => c.src.length), rest = page.html.length - b64.reduce((a, n) => a + n, 0);
    $btn("upPages").textContent = "Making the clips smaller…";
    page = await make(clipLimit(b64.map((n) => n * 0.75), (limit - rest) * 0.75) * 0.97);
    if (new Blob([page.html]).size > limit) throw new Error("it's too big even with smaller clips. Take a clip or two out of the page, then try again.");
  }
  return page;
}
const canGit = () => hasFs() && !!P.desktop?.childProcess && !!P.home;
function runGit(args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = "", stderr = "";
    const p = P.desktop!.childProcess!.spawn("git", args, {});
    const t = setTimeout(() => { try { p.kill(); } catch {} reject(new Error("it timed out")); }, 1_200_000);
    p.stdout.on("data", (c) => (stdout += String(c)));
    p.stderr.on("data", (c) => (stderr += String(c)));
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, stdout, stderr }); });
  });
}
const outLink = (href: string, text: string, cls = "") => el("a", { href, target: "_blank", rel: "noopener", text, class: cls });
/** Say what stops the one-press upload before any work is done, with the way to fix it. */
function showCantUpload() {
  const noAccess = needsAllow();
  $("upInfo").replaceChildren(
    el("p", { text: noAccess ? "Uploading needs file access, and Claude turns it off after every update of this app." : P.desktop ? "This version of the Claude app can't run Git, which uploading needs. Update the Claude app, then try again." : "Uploading only works in the Claude desktop app, with Exegesis open in its own window. This one is open in a browser or a chat." }),
    el("div", { class: "row" }, noAccess ? el("button", { class: "btn sm tonal", type: "button", text: "Allow file access and upload", onclick: () => $("upPages").click() }) : null,
      el("button", { class: "btn sm", type: "button", text: "Save the page and upload it by hand", onclick: () => uploadReview(true) })));
  upFor = S.sid; $("upInfo").hidden = false; $("upInfo").scrollIntoView({ block: "nearest" });
}
function showUpload(repo: Repo, done: boolean, reason = "", path = "", said = "") {
  const url = reviewUrl(repoSite(repo), S.rv.slug), box = $("upInfo");
  const live = el("p", {}, done ? "Uploaded. In about a minute it's live at " : "In about a minute it's live at ", outLink(url, url.replace("https://", "")));
  const copy = el("button", { class: "btn sm", type: "button", text: "Copy link", onclick: () => copyText(url) });
  box.replaceChildren(...(done ? [live, copy] : [
    el("p", { text: `${reason ? reason + " " : ""}The page is saved on your computer as ${S.rv.slug}.html. Two steps are left:` }),
    ...(said ? [el("details", {}, el("summary", { text: "What Git said" }), el("p", { class: "muted small", text: said }))] : []),
    el("ol", {}, el("li", {}, outLink(uploadPage(repo), "Open GitHub's upload page"), " and drag the file in."), el("li", { text: "Press Commit changes." })),
    live, ...(path.includes("/") ? [el("button", { class: "btn sm", type: "button", text: "Show the file", onclick: () => P.desktop!.shell.showItemInFolder(path) })] : []), copy]));
  upFor = S.sid; box.hidden = false; box.scrollIntoView({ block: "nearest" });
}
const WHY_NOT = {
  "no-git": "This computer doesn't have Git, which one-press uploading needs.",
  login: "GitHub didn't accept the upload from this computer. Its Git may not be signed in.",
  network: "GitHub couldn't be reached.",
  other: "The upload didn't go through.",
} as const;
$("upPages").addEventListener("click", async () => {
  if (exporting) return;
  if (needsAllow()) await askAccess();
  if (ARTIFACT && !canGit()) showCantUpload(); else uploadReview();
});
function uploadReview(byHand = false) {
  const repo = parseRepo(S.settings.repo);
  if (!repo || exportBlocker()) return;
  void withClips("upPages", async () => {
    $("upInfo").hidden = true;
    await markExported();
    const file = `${S.rv.slug}.html`, sid = S.sid;
    let reason = "", said = "";
    if (!byHand && canGit()) {
      const { files, missing } = await pageFiles();
      $btn("upPages").textContent = "Uploading…";
      const dir = `${P.home}/.aggy-exegesis/upload/${repo.owner}-${repo.name}`;
      try {
        await gitUpload({ run: runGit, dir, url: `https://github.com/${repo.owner}/${repo.name}.git`, owner: repo.owner, files: [...files.keys()], folder: S.rv.slug, was: S.rv.was, message: `Add the ${S.title.trim() || "Untitled"} review`,
          write: async () => { 
            await P.desktop!.fs!.mkdir(`${dir}/${S.rv.slug}`, { recursive: true });
            for (const [path, b] of files) await P.desktop!.fs!.writeFile(`${dir}/${path}`, new Uint8Array(await b.arrayBuffer()));
          } });
        if (S.sid === sid) {
          S.rv.publish_state = "published"; S.rv.url = reviewUrl(repoSite(repo), S.rv.slug);
          await persistNow(); renderLibrary(); showUpload(repo, true);
        }
        toast("Uploaded to GitHub Pages.", "ok");
        return missing;
      } catch (e) {
        console.warn("upload", e);
        said = errText(e).slice(0, 600);
        reason = WHY_NOT[(e as { problem?: keyof typeof WHY_NOT }).problem ?? problemOf(errText(e))];
      }
    }
    const { html, missing } = await pageWithin(DRAG_LIMIT);
    const path = await saveOut(file, html, "text/html");
    if (S.sid === sid) showUpload(repo, false, reason, path, said);
    return missing;
  });
}
$("dlMd").addEventListener("click", async () => {
  if (exportBlocker()) return;
  await markExported();
  await saveOut(`${S.rv.slug}.md`, mdFor(record(), null), "text/markdown");
  if (S.points.points.some((p) => p.screenshot)) toast("A text file can't hold screenshots. The web page has them.");
});

/* ---- clips tab ---- */
function renderClipProgress(c: ClipItem) {
  const pill = document.querySelector(`#clipList .clip[data-clip="${c.id}"] .pill`);
  if (pill && c.status === "saving") pill.textContent = `saving ${Math.round((c.progress || 0) * 100)}%`;
}
function renderClips() {
  const list = $("clipList"); list.textContent = "";
  $("saveAll").hidden = !S.clips.some((c) => c.status === "suggested");
  if (!S.clips.length) { list.append(el("div", { class: "emptynote", text: "Claude suggests clips here. You can also cut your own under the video." })); return; }
  [...S.clips].sort((a, b) => a.start - b.start).forEach((c) => {
    const say = c.status === "saving" ? "Saving" : c.status === "error" ? "Didn't save" : inPage(c) ? "In your page" : c.status === "saved" ? "Saved" : "";
    const item = el("div", { class: "clip", "data-clip": c.id },
      el("div", { class: "hd" },
        el("input", { type: "text", class: "cliptitle", value: c.title, "data-title": "1", placeholder: `Clip at ${fmt(c.start)}`, "aria-label": "Clip name" }),
        say ? el("span", { class: "pill " + (inPage(c) && c.status !== "saving" ? "saved" : c.status), text: say }) : null),
      c.why ? el("p", { class: "muted", text: c.why }) : null,
      el("div", { class: "row" }, clipTime(c, "start"), el("span", { class: "muted", text: "to" }), clipTime(c, "end"), el("span", { class: "muted", text: `${Math.round(c.end - c.start)} seconds` }), inPage(c) ? clipSection(c) : null));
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
      el("button", { class: "btn sm", type: "button", "data-a": "save", disabled: c.status === "saving", text: c.status === "saved" ? "Save file again" : "Save file" }),
      inPage(c) ? el("button", { class: "btn sm", type: "button", "data-a": "out", disabled: c.status === "saving", text: "Take out" })
        : el("button", { class: "btn sm tonal", type: "button", "data-a": "keep", disabled: c.status === "saving", text: "Add to page" })));
    list.append(item);
  });
}
$("clipList").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("button[data-a]"), id = b?.closest<HTMLElement>(".clip")?.dataset.clip;
  const c = S.clips.find((x) => x.id === id); if (b && c) clipAction(c, b.dataset.a);
});
$("clipList").addEventListener("change", (e) => {
  if (clipField(e.target) || !(e.target instanceof HTMLSelectElement)) return;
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
      await idb.del("sessions", id); await idb.delPrefix("shots", id + "/"); await recordings.drop(id); keptIds.delete(id);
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
  for (const n of shotNames(record())) { const b = await idb.get<Blob>("shots", `${S.sid}/${n}`); if (b) shots[n] = await blobToDataUrl(b); }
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
async function renderKept() {
  const l = await recordings.list();
  $("keptRow").hidden = !l.length;
  $("keptTxt").textContent = `The app keeps a copy of your ${l.length === 1 ? "last recording" : `last ${l.length} recordings`} (${fmtBytes(l.reduce((a, k) => a + k.size, 0))}), so reviews open with their video.`;
}
$("keptClear").addEventListener("click", async () => { await recordings.clear(); keptIds.clear(); void renderKept(); toast("Copies removed. Your own files are still where you saved them.", "ok"); });
function openSettings() { renderSettingsFields(); void renderKept(); $("settings").hidden = false; $("setClose").focus(); }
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
  $sel("sStyle").value = s.style; $sel("sLength").value = s.length; $sel("sClipMode").value = s.clipMode; $sel("sBg").value = s.socialsBg; $in("sOutDir").value = s.outDir; ($("sKnown") as HTMLTextAreaElement).value = knownLines(s.known); $in("sSite").value = s.site; $in("sRepo").value = s.repo;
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
bind("sKnown", (v) => (S.settings.known = parseKnown(v)));
bind("sRepo", (v) => { S.settings.repo = v.trim(); renderReviewButtons(); });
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
    if (addAt) closeAdder();
    if (!$("kbPop").hidden) { $("kbPop").hidden = true; $("kbBtn").setAttribute("aria-expanded", "false"); }
    return;
  }
  if (!$("tour").hidden) {
    if (e.key === "ArrowLeft" && tourPage > 0) { tourPage--; renderTour(); e.preventDefault(); }
    else if (e.key === "ArrowRight") { if (tourPage < TOUR_PAGES.length - 1) { tourPage++; renderTour(); } else closeTour(); e.preventDefault(); }
    return;
  }
  const t = e.target as HTMLElement | null;
  if (t && (/^(INPUT|TEXTAREA|SELECT|VIDEO)$/.test(t.tagName) || t.isContentEditable)) return;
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
  else if (k === "p" || k === "P") openAdder("");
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
  for (const k of await recordings.list()) keptIds.add(k.id);
  await allSessions();
  renderRecent(); renderLibBadge();
  void checkModels();
})();
initPlatform(bootReady).catch((e) => { renderMode(); toast("Startup problem: " + errText(e), "error"); });

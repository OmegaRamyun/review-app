// Provider tables + pure response parsers for transcription, subtitle import,
// and OBS track roles. No DOM, no network: tested by providers.test.mjs.

export interface Seg { s: number; e: number; t: string }

export type TKind = "openai" | "deepgram" | "assembly" | "eleven" | "browser" | "local";

export interface TProv {
  label: string;
  short: string;
  price: string;
  kind: TKind;
  url?: string;
  model?: string;
  /** Field name for segment timestamps (OpenAI style is "timestamp_granularities[]"). */
  gran?: string;
  /** Omit response_format (Mistral). */
  noFmt?: boolean;
  nokey?: boolean;
  keyOptional?: boolean;
  nomodel?: boolean;
  custom?: boolean;
  keyUrl?: string;
  /** Seconds of audio per request/chunk (progress + resume granularity). */
  chunk: number;
  /** "ok" = browser calls known to be allowed; "maybe" = untested from a browser. */
  cors: "ok" | "maybe";
}

export const TP: Record<string, TProv> = {
  browser: { label: "This computer (free)", short: "this computer", price: "free", kind: "browser", nokey: true, chunk: 5 * 60, cors: "ok" },
  groq: { label: "Groq · Whisper Large v3 Turbo", short: "Groq", price: "~$0.04/hr", kind: "openai", url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo", keyUrl: "https://console.groq.com/keys", chunk: 30 * 60, cors: "ok" },
  openai: { label: "OpenAI · whisper-1", short: "OpenAI", price: "~$0.36/hr", kind: "openai", url: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1", keyUrl: "https://platform.openai.com/api-keys", chunk: 30 * 60, cors: "ok" },
  mistral: { label: "Mistral · Voxtral Mini", short: "Mistral", price: "~$0.06/hr", kind: "openai", url: "https://api.mistral.ai/v1/audio/transcriptions", model: "voxtral-mini-latest", gran: "timestamp_granularities", noFmt: true, keyUrl: "https://console.mistral.ai/api-keys", chunk: 30 * 60, cors: "maybe" },
  deepgram: { label: "Deepgram · Nova-3", short: "Deepgram", price: "~$0.26/hr", kind: "deepgram", model: "nova-3", keyUrl: "https://console.deepgram.com/", chunk: 60 * 60, cors: "maybe" },
  assemblyai: { label: "AssemblyAI · Universal", short: "AssemblyAI", price: "~$0.15/hr", kind: "assembly", nomodel: true, keyUrl: "https://www.assemblyai.com/dashboard/api-keys", chunk: 60 * 60, cors: "maybe" },
  elevenlabs: { label: "ElevenLabs · Scribe", short: "ElevenLabs", price: "~$0.22–0.40/hr", kind: "eleven", model: "scribe_v1", keyUrl: "https://elevenlabs.io/app/settings/api-keys", chunk: 60 * 60, cors: "maybe" },
  custom: { label: "Custom OpenAI-compatible endpoint", short: "Custom endpoint", price: "varies", kind: "openai", model: "", custom: true, keyOptional: true, chunk: 30 * 60, cors: "maybe" },
  local: { label: "Whisper command on this computer (Claude desktop app only)", short: "Local command", price: "free", kind: "local", nokey: true, chunk: 0, cors: "ok" },
};

export type RKind = "account" | "chat" | "anthropic" | "oai";
export interface RProv { label: string; kind: RKind; base?: string; model?: string; nokey?: boolean; keyOptional?: boolean; keyUrl?: string; cors: "ok" | "maybe" }

export const RP: Record<string, RProv> = {
  account: { label: "Your Claude account", kind: "account", cors: "ok" },
  chat: { label: "Claude, by copy and paste (free, no key)", kind: "chat", cors: "ok" },
  gemini: { label: "Google Gemini (free tier available)", kind: "oai", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", keyUrl: "https://aistudio.google.com/apikey", cors: "ok" },
  anthropic: { label: "Anthropic (Claude API key)", kind: "anthropic", model: "claude-sonnet-5-5", keyUrl: "https://console.anthropic.com/settings/keys", cors: "ok" },
  openai: { label: "OpenAI", kind: "oai", base: "https://api.openai.com/v1", model: "gpt-5-mini", keyUrl: "https://platform.openai.com/api-keys", cors: "ok" },
  openrouter: { label: "OpenRouter", kind: "oai", base: "https://openrouter.ai/api/v1", model: "openrouter/auto", keyUrl: "https://openrouter.ai/keys", cors: "ok" },
  groq: { label: "Groq", kind: "oai", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", keyUrl: "https://console.groq.com/keys", cors: "ok" },
  mistral: { label: "Mistral", kind: "oai", base: "https://api.mistral.ai/v1", model: "mistral-medium-latest", keyUrl: "https://console.mistral.ai/api-keys", cors: "maybe" },
  deepseek: { label: "DeepSeek", kind: "oai", base: "https://api.deepseek.com/v1", model: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys", cors: "maybe" },
  ollama: { label: "Ollama (local, no key)", kind: "oai", base: "http://localhost:11434/v1", model: "llama3.1:8b", nokey: true, cors: "maybe" },
  lmstudio: { label: "LM Studio (local, no key)", kind: "oai", base: "http://localhost:1234/v1", model: "", nokey: true, cors: "maybe" },
  custom: { label: "Custom OpenAI-compatible", kind: "oai", base: "", model: "", keyOptional: true, cors: "maybe" },
};

/** Whisper models for in-browser transcription (transformers.js). */
export const BROWSER_MODELS: readonly { id: string; label: string; mb: number; speed: number }[] = [
  { id: "Xenova/whisper-tiny", label: "Fast, rougher (40 MB)", mb: 40, speed: 1 },
  { id: "Xenova/whisper-base", label: "Balanced (80 MB)", mb: 80, speed: 2 },
  { id: "Xenova/whisper-small", label: "Best, slower (250 MB)", mb: 250, speed: 5 },
];

/**
 * Rough time to transcribe `seconds` of audio in the browser, as [low, high] seconds.
 * WebGPU runs well under real time on a decent GPU; CPU (WASM, single-threaded on
 * GitHub Pages) runs around real time for tiny and much slower for bigger models.
 */
export function browserEta(seconds: number, model: string, webgpu: boolean): [number, number] {
  const m = BROWSER_MODELS.find((x) => x.id === model) ?? BROWSER_MODELS[0];
  const [lo, hi] = webgpu ? [0.05, 0.3] : [0.5, 1.5];
  return [seconds * lo * m.speed, seconds * hi * m.speed];
}

// ---------- response parsers (all return segments on the recording's timeline) ----------

/** OpenAI-style verbose_json (OpenAI, Groq, Mistral, custom). */
export function parseOpenAI(j: { segments?: { start: number; end: number; text?: string }[]; text?: string }, offset: number, dur: number): Seg[] {
  let segs = (j.segments ?? []).map((x) => ({ s: x.start + offset, e: x.end + offset, t: String(x.text ?? "").trim() })).filter((x) => x.t);
  if (!segs.length && j.text) segs = [{ s: offset, e: offset + dur, t: String(j.text).trim() }];
  return segs;
}

interface DeepgramJson {
  results?: {
    utterances?: { start: number; end: number; transcript?: string }[];
    channels?: { alternatives?: { transcript?: string; words?: { word?: string; punctuated_word?: string; start: number; end: number }[] }[] }[];
  };
}
/** Utterances when the request asked for them, else the word list grouped into lines, else one flat block. */
export function parseDeepgram(j: DeepgramJson, offset: number, dur: number): Seg[] {
  const utt = (j.results?.utterances ?? []).map((u) => ({ s: u.start + offset, e: u.end + offset, t: String(u.transcript ?? "").trim() })).filter((x) => x.t);
  if (utt.length) return utt;
  const alts = (j.results?.channels ?? []).map((c) => c.alternatives?.[0]);
  const lines = alts.flatMap((a) => wordsToLines((a?.words ?? []).map((w) => ({ s: w.start + offset, e: w.end + offset, t: String(w.punctuated_word ?? w.word ?? "") }))));
  if (lines.length) return lines.sort((a, b) => a.s - b.s);
  const t = alts[0]?.transcript;
  return t ? [{ s: offset, e: offset + dur, t }] : [];
}

/** AssemblyAI /sentences (times in milliseconds). */
export function parseAssembly(j: { sentences?: { start: number; end: number; text?: string }[] }, offset: number): Seg[] {
  return (j.sentences ?? []).map((x) => ({ s: x.start / 1000 + offset, e: x.end / 1000 + offset, t: String(x.text ?? "").trim() })).filter((x) => x.t);
}

/** Timed words → lines (break on sentence end, >0.8 s pause, or 12 s length). */
function wordsToLines(words: readonly Seg[]): Seg[] {
  const segs: Seg[] = [];
  let cur: Seg | null = null;
  const flush = () => { if (cur && cur.t) segs.push(cur); cur = null; };
  for (const w of words) {
    if (cur && (w.s - cur.e > 0.8 || w.e - cur.s > 12)) flush();
    if (!cur) cur = { s: w.s, e: w.e, t: "" };
    cur.t += (cur.t ? " " : "") + w.t;
    cur.e = w.e;
    if (/[.!?…]["')\]]*$/.test(w.t)) flush();
  }
  flush();
  return segs;
}

export function parseEleven(j: { words?: { text: string; start: number; end: number; type?: string }[]; text?: string }, offset: number, dur: number): Seg[] {
  const segs = wordsToLines((j.words ?? []).filter((w) => w.type !== "spacing").map((w) => ({ s: w.start + offset, e: w.end + offset, t: w.text })));
  if (!segs.length && j.text) segs.push({ s: offset, e: offset + dur, t: String(j.text).trim() });
  return segs;
}

/** transformers.js output with return_timestamps: true. Missing end borrows the next start (or chunk end). */
export function parseWhisperChunks(chunks: { text: string; timestamp: [number | null, number | null] }[], offset: number, dur: number): Seg[] {
  const out: Seg[] = [];
  chunks.forEach((c, i) => {
    const t = String(c.text ?? "").trim();
    const [s, e] = c.timestamp ?? [null, null];
    if (!t || s === null || !Number.isFinite(s)) return;
    const next = chunks[i + 1]?.timestamp?.[0];
    const end = e !== null && Number.isFinite(e) && e >= s ? e : (typeof next === "number" ? next : dur);
    out.push({ s: s + offset, e: Math.min(end, dur) + offset, t });
  });
  return out;
}

/** Pick the most useful error text out of an API error body. */
export function apiErrorText(status: number, body: string): string {
  let msg = "";
  try {
    const j = JSON.parse(body);
    const pick = (v: unknown): string => typeof v === "string" ? v : v && typeof v === "object" ? String((v as { message?: unknown }).message ?? "") || JSON.stringify(v) : "";
    msg = pick(j.error) || pick(j.detail) || pick(j.message) || pick(j.err_msg);
  } catch { /* not JSON */ }
  msg = msg || body.slice(0, 300) || "request failed";
  const hint = status === 401 || status === 403 ? " Check that the API key in Settings is right." :
    status === 413 ? " The audio piece was too big for this provider." :
    status === 429 ? " You hit the provider's rate limit or ran out of credit. Wait a minute or check your account." : "";
  return `HTTP ${status}: ${msg}${hint}`;
}

// ---------- subtitles ----------

export function parseClockSub(s: string): number | null {
  const m = String(s).trim().replace(",", ".").match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : null;
}

export function parseSubs(text: string): Seg[] {
  const segs: Seg[] = [];
  for (const b of text.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = b.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, rest] = lines[i].split("-->");
    const s = parseClockSub(a), e = parseClockSub((rest || "").trim().split(/\s+/)[0]);
    const t = lines.slice(i + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (s !== null && e !== null && t) segs.push({ s, e, t });
  }
  return segs;
}

export function parsePlain(text: string, duration: number): Seg[] {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const re = /^\[?(\d{1,2}(?::\d{2}){1,2})\]?\s*[-–:]?\s*(.+)$/;
  const timed = lines.map((l) => l.match(re)).filter((m): m is RegExpMatchArray => !!m);
  if (timed.length >= Math.max(2, lines.length * 0.5)) {
    const segs = timed.map((m) => ({ s: parseClockSub(m[1]) ?? 0, e: 0, t: m[2] }));
    segs.forEach((x, i) => { x.e = segs[i + 1] ? segs[i + 1].s : x.s + 5; });
    return segs;
  }
  const D = duration || lines.length * 5;
  return lines.map((t, i) => ({ s: (i / lines.length) * D, e: ((i + 1) / lines.length) * D, t }));
}

/** A result file saved from Deepgram. Null when the text isn't JSON at all. */
function parseJsonTranscript(text: string, name: string, duration: number): Seg[] | null {
  const named = /\.json$/i.test(name);
  if (!named && !text.trimStart().startsWith("{")) return null;
  let j: DeepgramJson & { metadata?: { duration?: number } };
  try { j = JSON.parse(text.trim()); } catch {
    if (named) throw new Error("that JSON file is incomplete or damaged");
    return null;
  }
  if (!j?.results?.channels && !j?.results?.utterances) throw new Error("that JSON file isn't a Deepgram result");
  return parseDeepgram(j, 0, j.metadata?.duration || duration);
}

export function parseTranscriptFile(text: string, name: string, duration: number): Seg[] {
  const json = parseJsonTranscript(text, name, duration);
  if (json) return json;
  let segs = /\.(srt|vtt)$/i.test(name) || text.includes("-->") ? parseSubs(text) : [];
  if (!segs.length) segs = parsePlain(text, duration);
  return segs.sort((a, b) => a.s - b.s);
}

const p2 = (n: number) => String(n).padStart(2, "0");
export function srtTime(t: number): string {
  const ms = Math.round(Math.max(0, t) * 1000), h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  return `${p2(h)}:${p2(m)}:${p2(s)},${String(ms % 1000).padStart(3, "0")}`;
}
export const toSRT = (segs: readonly Seg[]) => segs.map((g, i) => `${i + 1}\n${srtTime(g.s)} --> ${srtTime(g.e)}\n${g.t}\n`).join("\n");

// ---------- OBS track roles ----------

export type Role = "mixed" | "voice" | "game" | "ignore";
export const ROLES: Record<Role, string> = { mixed: "Mixed (game + voice)", voice: "Voice only", game: "Game only", ignore: "Ignore" };
export interface TrackInfo { n: number; name: string | null }

/** Name-based guess, then position: 1 track = mixed; else 1 mixed, 2 voice, 3 game, rest ignore. */
export function guessRoles(tracks: readonly TrackInfo[]): Record<number, Role> {
  const r: Record<number, Role> = {};
  for (const t of tracks) {
    const nm = t.name ?? "";
    const g: Role | null = /mic|voice|commentary|vo\b/i.test(nm) ? "voice" : /game|desktop/i.test(nm) ? "game" : /mix|all|master/i.test(nm) ? "mixed" : null;
    if (g) r[t.n] = g;
  }
  tracks.forEach((t, i) => {
    if (!r[t.n]) r[t.n] = tracks.length === 1 || i === 0 ? "mixed" : i === 1 ? "voice" : i === 2 ? "game" : "ignore";
  });
  return r;
}

/** Track to transcribe: Voice, else Mixed, else the first. */
export function transcribeTrack(tracks: readonly TrackInfo[], roles: Record<number, Role>): number {
  const by = (ro: Role) => tracks.find((t) => roles[t.n] === ro);
  return (by("voice") ?? by("mixed") ?? tracks[0] ?? { n: 1 }).n;
}

export type ClipAudio = "clean" | "commentary" | "all";

/** Track numbers to keep in a clip. Clean = game only; commentary = the mixed track (or game+voice); all = every non-ignored. */
export function keepTracks(mode: ClipAudio, tracks: readonly TrackInfo[], roles: Record<number, Role>): number[] {
  const by = (ro: Role) => tracks.filter((t) => (roles[t.n] ?? "mixed") === ro).map((t) => t.n);
  if (mode === "clean") return by("game");
  if (mode === "all") return tracks.filter((t) => roles[t.n] !== "ignore").map((t) => t.n);
  const m = by("mixed").slice(0, 1);
  return m.length ? m : [...by("game"), ...by("voice")];
}

/** One track for re-encoded exports (Discord/Socials take a single AAC track). */
export function encodeTrack(mode: ClipAudio, tracks: readonly TrackInfo[], roles: Record<number, Role>): number | null {
  if (mode === "clean") return keepTracks("clean", tracks, roles)[0] ?? null;
  return keepTracks("commentary", tracks, roles)[0] ?? tracks[0]?.n ?? null;
}

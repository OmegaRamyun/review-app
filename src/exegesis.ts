// The exegesis: one AI call that reads the reviewer's spoken commentary (the
// transcript), their pinned points and markers, and writes the review sections
// (3Cs + Good/Bad/Ugly frame) plus suggested clips and chapters.
// Pure string logic, no DOM: tested by exegesis.test.mjs.
import { bucketLabel, bucketsFor, CORE_FULL, RAPID_BUCKETS, type Mode, type Point } from "./points";
import { fmtStamp, pointsIn } from "./review";

export type Style = "dev" | "consumer" | "playtest";
export type Length = "short" | "standard" | "long";

export interface Seg {
  s: number; e: number; t: string;
  /** The AI says this line is the game's own text: read aloud by the reviewer, or spoken by the game. */
  game?: boolean;
  /** The reviewer's own ruling on that. It always wins over the AI's. */
  mark?: "game" | "me";
}
/** Whose words a transcript line is: true when they belong to the game, not the reviewer. */
export const isGameLine = (g: Seg): boolean => (g.mark ? g.mark === "game" : g.game === true);
export interface Marker { t: number; note: string }

export interface ExegesisInput {
  title: string;
  mode: Mode;
  style: Style;
  length: Length;
  notes: string;
  who_for: string;
  segments: readonly Seg[];
  markers: readonly Marker[];
  points: readonly Point[];
  /** Words this reviewer's recordings got wrong before. */
  known?: readonly Fix[];
}

const STYLE: Record<Style, string> = {
  dev: "Style: developer feedback. Address the developer directly. Be specific and actionable: every criticism comes with a concrete suggestion.",
  consumer: "Style: consumer review. Write for players deciding whether to play it. Plain terms; say who the game is for.",
  playtest: "Style: playtest report. Terse bullet lines (start each with \"- \"), minimal prose. Tag each problem [Critical], [Major], [Minor] or [Polish].",
};
const WORDS: Record<Length, number> = { short: 300, standard: 700, long: 1200 };

const GUIDE: Record<string, string> = {
  overview: "what the game is and the hook, from what the reviewer said",
  character: "how the player character moves and feels (3Cs)",
  camera: "camera behaviour and framing (3Cs)",
  controls: "input, responsiveness, mapping (3Cs)",
  good: "what works",
  bad: "what doesn't work",
  ugly: "the most serious problems: bugs, crashes, deal-breakers",
  feedback: "prioritised, actionable suggestions as \"- \" bullet lines",
  questions: "things the reviewer was unsure about or contradicted themselves on — do not guess answers",
  verdict: "2–4 sentence overall take",
};

/** Which sections to ask for: the core frame (full) or the rapid buckets, plus any bucket that has pinned points. */
export function exegesisBuckets(mode: Mode, points: readonly Point[]): string[] {
  const base = mode === "rapid" ? RAPID_BUCKETS.map((b) => b.id) : [...CORE_FULL];
  const extra = [...new Set(points.map((p) => p.bucket))].filter((b) => !base.includes(b));
  // Keep the verdict last.
  const v = base.filter((b) => /verdict$/.test(b));
  return [...base.filter((b) => !/verdict$/.test(b)), ...extra, ...v];
}

/** Transcript as `[m:ss] text` lines, merging lines closer than `merge` seconds; markers interleaved. */
export function transcriptLines(segments: readonly Seg[], markers: readonly Marker[], merge = 0): string {
  const items: { s: number; t: string }[] = [];
  let grp: { s: number; t: string } | null = null, was: Seg["mark"];
  for (const g of segments) {
    // A line the reviewer has ruled on keeps its label, so it never merges into the other kind.
    if (merge && grp && g.s - grp.s < merge && g.mark === was) { grp.t += " " + g.t; continue; }
    was = g.mark;
    grp = { s: g.s, t: (g.mark === "game" ? "(GAME TEXT) " : g.mark === "me" ? "(REVIEWER) " : "") + g.t };
    items.push(grp);
  }
  for (const m of markers) items.push({ s: m.t, t: "MARKER: " + (m.note || "(no note)") });
  items.sort((a, b) => a.s - b.s);
  return items.map((i) => `[${fmtStamp(i.s)}] ${i.t}`).join("\n");
}

/** The full prompt, shrunk to fit `maxChars` by merging transcript lines; `warn` is set if it still had to cut. */
/** What to look for. A real word in the wrong place is the easiest one to miss. */
export const MISHEARD = "The transcript was typed by a machine from someone talking over a game, so some words are misheard. Look for names of games, people and places, game terms, and nonsense words. Also look for ordinary words that make no sense at that moment: say the line out loud and think of what sounds the same in a talk about a game. \"There's a audiobook there\" is \"There's an audio bug there\".";
export const knownText = (known: readonly Fix[] = []): string => (known.length ? `Misheard in this reviewer's recordings before: ${known.slice(0, 40).map((f) => `"${f.heard}" was "${f.meant}"`).join(", ")}.` : "");
export function exegesisPrompt(input: ExegesisInput, maxChars = 240000): { prompt: string; buckets: string[]; warn: string } {
  const mine = input.points.filter((p) => !p.ai); // the AI's own earlier points are not the reviewer's words
  const buckets = exegesisBuckets(input.mode, mine);
  // Every other bucket is open to points; a section comes with it so nothing is left half-filled.
  const spare = bucketsFor(input.mode).map((b) => b.id).filter((b) => !buckets.includes(b));
  const words = input.mode === "rapid" ? Math.min(WORDS[input.length], 350) : WORDS[input.length];
  const sec = buckets.map((b) => `- "${b}": ${bucketLabel(b).replace(/ \(rapid\)$/, "")}${GUIDE[b] ? " — " + GUIDE[b] : ""}`).join("\n");
  const pts: string[] = [];
  for (const b of buckets) {
    for (const p of pointsIn(mine, b)) {
      const note = p.text.trim() || "(no note)";
      pts.push(`[${fmtStamp(p.time)}] (${b}) ${note}${p.quote.trim() ? ` — said: "${p.quote.trim()}"` : ""}`);
    }
  }
  const head = [
    "You help a game reviewer turn their spoken, rambling commentary — recorded while playing — into a first-draft review.",
    "Write in the reviewer's own first-person voice and keep their opinions. Use ONLY what the transcript, points and notes say:",
    "never invent mechanics, story details, names, numbers or opinions. If a section has nothing to go on, write exactly",
    "\"Not discussed in the recording.\" Cite moments with timestamps in square brackets like [12:34].",
    "Criticism must be constructive: what happened, why it hurts, and a concrete suggestion. Do not give a score.",
    "The recording may be a live stream. Skip talk that isn't about the game: chat, donations, and breaks.",
    "The reviewer often reads the game's dialogue, narration and menus aloud, and the game may have voices of its own. The transcript does not mark this, so work it out: story narration, characters talking to each other, and lines that answer nothing the reviewer said are the GAME's words, even when they say \"I\" or \"my\".",
    "The game's words are never the reviewer's opinion, history or feelings. What counts as the review is how the reviewer reacts to them: laughing, praising, complaining, or being confused. If a line of the game matters, say it is the game's line.",
    input.mode === "rapid" ? "This is a demo-day quick take: short, punchy, one or two sentences per section." : "",
    STYLE[input.style] ?? STYLE.dev,
    `Total length: about ${words} words across all sections.`,
    "",
    "Reply with ONE JSON object in a single code block and nothing else (no artifact, no file), shaped exactly like:",
    '{"title": "name of the game", "verdict_line": "one-line verdict", "who_for": "who would like it", "sections": {"<section id>": "<prose; separate paragraphs with a blank line>"}, "points": [{"t": "m:ss", "bucket": "<bucket id>", "quote": "words copied from the transcript", "text": "one-sentence note"}], "chapters": [{"t": "m:ss", "title": "..."}], "clips": [{"start": "m:ss", "end": "m:ss", "title": "short title", "why": "why this moment matters"}], "fixes": [{"heard": "wrong words", "meant": "right words", "sure": true}], "game_text": ["m:ss-m:ss"]}',
    "Use exactly these section ids:",
    sec,
    "title, verdict_line (up to 12 words) and who_for (up to 10 words) come from what the reviewer said. Leave one empty if they never said it.",
    "points: sort the moments worth keeping into buckets, 10–30 for a full session, spread over the whole recording. A bucket id is one of the section ids above" + (spare.length ? `, or one of: ${spare.map((b) => `"${b}" (${bucketLabel(b).replace(/ \(rapid\)$/, "")})`).join(", ")}. If you use one of those, write a section for it too.` : "."),
    "Copy each quote word for word (up to 25 words) from the line at that time. The note says what the reviewer thought, in their voice. Quote the reviewer's reaction, not the game text they were reading.",
    "game_text: every stretch of the transcript that is the game's words. Each entry is the time of its first line and the time of its last line; use the same time twice for a single line. Leave out lines where the reviewer is reacting, and lines you can't tell. Lines marked (GAME TEXT) or (REVIEWER) were settled by the reviewer: follow them.",
    MISHEARD,
    "fixes: list up to 40 of them. \"heard\" is copied exactly from one transcript line, long enough that the same words are never right somewhere else. Set \"sure\" to false when it is only your best guess: the reviewer listens and decides. Leave grammar, swearing and slang alone. Do this first, then read every line with the right words in it: a misheard word can hide a problem or a joke that belongs in the review. Use the right words yourself in the sections and notes. If you are not sure, still make a point of that moment.",
    knownText(input.known),
    "chapters: 3–10 entries, the first at 0:00. clips: 3–8 of your points that are better seen than read. Each clip is 5–60 seconds long, contains the time of its point, and starts at the line before the thing the reviewer reacts to.",
    "",
    `Game: ${input.title.trim() || "(untitled)"}`,
    input.who_for.trim() ? `Who it's for (reviewer's words): ${input.who_for.trim()}` : "",
    input.notes.trim() ? `Reviewer's extra notes: ${input.notes.trim()}` : "",
    pts.length ? "\nPOINTS the reviewer pinned (their own notes; weight these heavily):\n" + pts.join("\n") : "",
    "\nTRANSCRIPT ([timestamp] spoken words; MARKER lines are notes pinned while watching):",
  ].filter((l) => l !== "").join("\n");
  let body = "";
  let warn = "";
  for (const merge of [0, 20, 60, 180]) {
    body = transcriptLines(input.segments, input.markers, merge);
    if (head.length + body.length + 1 <= maxChars) break;
  }
  if (head.length + body.length + 1 > maxChars) {
    body = body.slice(0, Math.max(0, maxChars - head.length - 1));
    warn = "The transcript is very long, so the end was cut to fit the AI's limit. Later parts are not covered.";
  }
  if (!input.segments.length && !input.markers.length) body = "(no transcript — work from the points only)";
  return { prompt: head + "\n" + body, buckets, warn };
}

/** Line numbers inside the time ranges the AI gave as the game's own words. Null when it gave none at all. */
export function gameLines(v: unknown, segments: readonly Seg[]): number[] | null {
  if (!Array.isArray(v)) return null;
  // Times in the prompt are whole seconds, so compare whole seconds.
  const spans = v.flatMap((r) => {
    const [a, b] = String(r ?? "").split(/\s*(?:-|–|—|to)\s*/).map(parseClock);
    if (a === null || a === undefined) return [];
    const end = b ?? a;
    return end >= a ? [[Math.floor(a), Math.floor(end)]] : [];
  });
  return segments.flatMap((g, i) => (spans.some(([a, b]) => Math.floor(g.s) >= a && Math.floor(g.s) <= b) ? [i] : []));
}

/** True when a point's whole quote is the game's words. Worked out live, so correcting a line corrects the point. */
export function quoteIsGame(p: { time: number; quote: string }, segments: readonly Seg[]): boolean {
  let rest = p.quote.trim();
  if (!rest) return false;
  let i = segments.findIndex((g) => Math.abs(g.s - p.time) < 15 && !!g.t.trim() && rest.startsWith(g.t.trim()));
  if (i < 0) return false;
  for (; i < segments.length && rest; i++) {
    const t = segments[i].t.trim();
    if (!rest.startsWith(t)) return false;
    if (!isGameLine(segments[i])) return false;
    rest = rest.slice(t.length).trim();
  }
  return !rest;
}

export interface FoundPoint { bucket: string; time: number; quote: string; text: string }
/** Words the AI thinks were misheard. Nothing changes until the reviewer accepts one. */
export interface Fix { heard: string; meant: string; /** Claude's best guess: listen before changing it. */ unsure?: boolean }
export interface ExegesisResult {
  /** Suggestions for the top of the review; empty when the AI had nothing to go on. */
  head: { title: string; verdict: string; who_for: string };
  fixes: Fix[];
  /** Lines that are the game's words; null when the answer didn't say. */
  game: number[] | null;
  sections: Record<string, string>;
  points: FoundPoint[];
  chapters: { t: number; title: string }[];
  clips: { start: number; end: number; title: string; why: string }[];
}

export function parseClock(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, v);
  const m = String(v ?? "").trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : null;
}

/** Pull the JSON object out of a reply (tolerates ``` fences and chatter around it). */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cands = [fence?.[1], t];
  for (const c of cands) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* try the outer braces */ }
    const a = c.indexOf("{"), b = c.lastIndexOf("}");
    if (a >= 0 && b > a) { try { return JSON.parse(c.slice(a, b + 1)); } catch { /* next */ } }
  }
  throw new Error("The AI's reply was not the JSON it was asked for. Try again.");
}

const fixRe = (heard: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${heard.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");

/** Line numbers where the misheard words appear. */
export const fixLines = (segments: readonly Seg[], fix: Fix): number[] => {
  const re = fixRe(fix.heard);
  return segments.flatMap((g, i) => (g.t.search(re) >= 0 ? [i] : []));
};
/** Put the right words in place, keeping a capital letter that starts the replaced words' sentence. */
export const fixText = (text: string, fix: Fix): string =>
  text.replace(fixRe(fix.heard), (m, at: number) => (/^\p{Lu}/u.test(m) && /(^|[.!?…]["')\]]*\s+)$/.test(text.slice(0, at)) ? fix.meant.charAt(0).toUpperCase() + fix.meant.slice(1) : fix.meant));

/** Fixes from earlier recordings whose misheard words are in this transcript too. */
export const knownFixes = (known: readonly Fix[], segments: readonly Seg[]): Fix[] => known.filter((f) => fixLines(segments, f).length).map(({ heard, meant }) => ({ heard, meant }));

/** How alike two bits of text sound, 0 to 1, by their letters. */
function alike(a: string, b: string): number {
  const x = a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), y = b.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) { const next = [i]; for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); row = next; }
  return x && y ? 1 - row[y.length] / Math.max(x.length, y.length) : 0;
}
/** The reviewer corrected a line by hand: the misheard words and the right ones, or null when they rewrote it. */
export function handFix(was: string, now: string): Fix | null {
  const a = was.trim().split(/\s+/), b = now.trim().split(/\s+/);
  let i = 0, j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const strip = (w: string[]) => w.join(" ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const heard = strip(a.slice(i, a.length - j)), meant = strip(b.slice(i, b.length - j));
  if (!heard || !meant || heard.toLowerCase() === meant.toLowerCase() || heard.length < 4 || heard.split(" ").length > 4 || meant.split(" ").length > 4) return null;
  return alike(heard, meant) >= 0.5 ? { heard, meant } : null;
}
/** Newest first, one entry for each misheard bit. */
export const remember = (known: readonly Fix[], f: Fix): Fix[] => [{ heard: f.heard, meant: f.meant }, ...known.filter((k) => k.heard.toLowerCase() !== f.heard.toLowerCase())].slice(0, 60);
/** The settings box: one "audiobook = audio bug" on each line. */
export const knownLines = (known: readonly Fix[]): string => known.map((f) => `${f.heard} = ${f.meant}`).join("\n");
export const parseKnown = (text: string): Fix[] => text.split("\n").flatMap((l) => { const m = /^\s*(.+?)\s*(?:=|→|->)\s*(.+?)\s*$/.exec(l); return m && m[1] !== m[2] ? [{ heard: m[1], meant: m[2] }] : []; }).slice(0, 60);

const GAME_WORDS = ["audio bug", "visual bug", "soft lock", "frame rate", "hitbox", "playtest", "game jam", "demo day", "pixel art", "game feel", "level design", "save file"];
/** Words for a transcription service to expect. */
export const listenFor = (title: string, known: readonly Fix[] = []): string[] =>
  [...new Set([title.trim(), ...known.map((f) => f.meant), ...GAME_WORDS].map((w) => w.replace(/[^\p{L}\p{N}' -]/gu, " ").replace(/\s+/g, " ").trim()).filter((w) => w && w.length <= 50))].slice(0, 40);

const wordsOf = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/**
 * Tie an AI point to what was really said: the transcript lines near its time that share
 * the most words with its quote. The quote then comes from the transcript, never from the AI.
 * Null when nothing was said anywhere near that time.
 */
export function groundPoint(time: number, quote: string, segments: readonly Seg[], reach = 45): { time: number; quote: string } | null {
  const near = segments.map((g, i) => ({ g, i })).filter(({ g }) => g.e >= time - reach && g.s <= time + reach);
  if (!near.length) return null;
  const want = wordsOf(quote), bag = new Set(want);
  let best = near[0], bestHits = -1, bestLen = 1;
  for (const c of near) {
    // Up to four lines in a row, since a quote often runs over several short ones.
    let words = 0, hits = 0;
    const seen = new Set<string>();
    for (let n = 1; n <= 4 && c.i + n <= segments.length; n++) {
      for (const w of wordsOf(segments[c.i + n - 1].t)) { words++; if (bag.has(w) && !seen.has(w)) { seen.add(w); hits++; } }
      const score = hits - words * 0.05 - Math.abs(c.g.s - time) * 0.002;
      if (hits && score > bestHits) { bestHits = score; best = c; bestLen = n; }
    }
  }
  if (bestHits < 0) best = near.reduce((a, c) => (Math.abs(c.g.s - time) < Math.abs(a.g.s - time) ? c : a));
  return { time: best.g.s, quote: segments.slice(best.i, best.i + bestLen).map((g) => g.t).join(" ") };
}

export function parseExegesis(text: string, buckets: readonly string[], duration = Infinity, segments: readonly Seg[] = [], allowed: readonly string[] = buckets): ExegesisResult {
  const v = extractJson(text) as { title?: unknown; verdict_line?: unknown; who_for?: unknown; sections?: unknown; points?: unknown; chapters?: unknown; clips?: unknown; fixes?: unknown; game_text?: unknown };
  if (!v || typeof v !== "object" || !v.sections || typeof v.sections !== "object")
    throw new Error("The AI's reply had no review sections. Press the button again.");
  const sections: Record<string, string> = {};
  for (const b of new Set([...buckets, ...allowed])) {
    const s = (v.sections as Record<string, unknown>)[b];
    if (typeof s === "string" && s.trim()) sections[b] = s.trim();
    else if (Array.isArray(s)) {
      const joined = s.map(String).join("\n").trim();
      if (joined) sections[b] = joined;
    }
  }
  const points = (Array.isArray(v.points) ? v.points : []).flatMap((p: { t?: unknown; bucket?: unknown; quote?: unknown; text?: unknown }): FoundPoint[] => {
    const t = parseClock(p?.t), bucket = String(p?.bucket ?? ""), note = String(p?.text ?? "").trim();
    if (t === null || t > duration || !note || !(buckets.includes(bucket) || allowed.includes(bucket))) return [];
    const at = groundPoint(t, String(p?.quote ?? ""), segments);
    return at ? [{ bucket, text: note, ...at }] : [];
  }).sort((a, b) => a.time - b.time);
  const seen = new Set<string>();
  const fixes = (Array.isArray(v.fixes) ? v.fixes : [])
    .map((f: { heard?: unknown; meant?: unknown; sure?: unknown }): Fix => ({ heard: String(f?.heard ?? "").trim(), meant: String(f?.meant ?? "").trim(), ...(f?.sure === false ? { unsure: true } : {}) }))
    .filter((f) => {
      const k = f.heard.toLowerCase();
      if (!f.heard || !f.meant || f.heard === f.meant || seen.has(k) || !fixLines(segments, f).length) return false;
      seen.add(k);
      return true;
    });
  const chapters = (Array.isArray(v.chapters) ? v.chapters : [])
    .map((c: { t?: unknown; title?: unknown }) => ({ t: parseClock(c?.t), title: String(c?.title ?? "").trim() }))
    .filter((c): c is { t: number; title: string } => c.t !== null && c.t <= duration && !!c.title)
    .sort((a, b) => a.t - b.t);
  const clips = (Array.isArray(v.clips) ? v.clips : [])
    .map((c: { start?: unknown; end?: unknown; title?: unknown; why?: unknown }) => {
      const start = parseClock(c?.start), end = parseClock(c?.end);
      return { start, end, title: String(c?.title ?? "").trim(), why: String(c?.why ?? "").trim() };
    })
    .filter((c): c is { start: number; end: number; title: string; why: string } =>
      c.start !== null && c.end !== null && c.end > c.start && c.start < duration)
    .map((c) => ({ ...c, end: Math.min(c.end, c.start + 60, duration) }));
  const line = (x: unknown) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, 160) : "");
  const head = { title: line(v.title), verdict: line(v.verdict_line), who_for: line(v.who_for) };
  return { head, sections, points, chapters, clips, fixes, game: gameLines(v.game_text, segments) };
}

export interface MdNote { time: number; text: string; quote: string; shot: string | null; game?: boolean }
export interface MdSection { label: string; prose: string; notes?: readonly MdNote[] }

/**
 * The review as plain Markdown, for people who want their own formatting.
 * `shotPath(name)` turns a screenshot into a relative link (null = leave images out).
 */
export function reviewMarkdown(
  title: string, verdict: string, who: string, score: string, sections: readonly MdSection[],
  opts: { kicker?: string; shotPath?: (name: string) => string | null; cover?: string; marks?: string } = {},
): string {
  const out = [`# ${title.trim() || "Untitled"} — review`];
  if (opts.kicker) out.push("", `*${opts.kicker}*`);
  const cover = opts.cover && opts.shotPath ? opts.shotPath(opts.cover) : null;
  if (cover) out.push("", `![${title.trim() || "Untitled"}](${cover})`);
  const meta = [
    verdict.trim() ? `**Verdict:** ${verdict.trim()}` : "",
    who.trim() ? `**Who it's for:** ${who.trim()}` : "",
    score.trim() ? `**Score:** ${score.trim()}` : "",
  ].filter(Boolean);
  if (meta.length) out.push("", meta.join("  \n"));
  for (const s of sections) {
    const notes = (s.notes ?? []).filter((n) => n.text.trim() || n.quote.trim() || n.shot);
    if (!s.prose.trim() && !notes.length) continue;
    out.push("", `## ${s.label}`);
    if (s.prose.trim()) out.push("", s.prose.trim());
    if (notes.length) {
      out.push("", "Field notes:", "");
      for (const n of notes) {
        const said = n.quote.trim() ? ` — ${n.game ? "from the game: " : ""}*"${n.quote.trim()}"*` : "";
        out.push(`- \`[${fmtStamp(n.time)}]\` ${n.text.trim() || "(no note)"}${said}`);
        const path = n.shot && opts.shotPath ? opts.shotPath(n.shot) : null;
        if (path) out.push(`  ![${s.label} at ${fmtStamp(n.time)}](${path})`);
      }
    }
  }
  if (opts.marks) out.push("", "## Marks", "", opts.marks);
  return out.join("\n") + "\n";
}

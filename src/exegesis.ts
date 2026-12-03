// The exegesis: one AI call that reads the reviewer's spoken commentary (the
// transcript), their pinned points and markers, and writes the review sections
// (3Cs + Good/Bad/Ugly frame) plus suggested clips and chapters.
// Pure string logic, no DOM: tested by exegesis.test.mjs.
import { bucketLabel, CORE_FULL, RAPID_BUCKETS, type Mode, type Point } from "./points";
import { fmtStamp, pointsIn } from "./review";

export type Style = "dev" | "consumer" | "playtest";
export type Length = "short" | "standard" | "long";

export interface Seg { s: number; e: number; t: string }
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
  let grp: { s: number; t: string } | null = null;
  for (const g of segments) {
    if (merge && grp && g.s - grp.s < merge) { grp.t += " " + g.t; continue; }
    grp = { s: g.s, t: g.t };
    items.push(grp);
  }
  for (const m of markers) items.push({ s: m.t, t: "MARKER: " + (m.note || "(no note)") });
  items.sort((a, b) => a.s - b.s);
  return items.map((i) => `[${fmtStamp(i.s)}] ${i.t}`).join("\n");
}

/** The full prompt, shrunk to fit `maxChars` by merging transcript lines; `warn` is set if it still had to cut. */
export function exegesisPrompt(input: ExegesisInput, maxChars = 240000): { prompt: string; buckets: string[]; warn: string } {
  const buckets = exegesisBuckets(input.mode, input.points);
  const words = input.mode === "rapid" ? Math.min(WORDS[input.length], 350) : WORDS[input.length];
  const sec = buckets.map((b) => `- "${b}": ${bucketLabel(b).replace(/ \(rapid\)$/, "")}${GUIDE[b] ? " — " + GUIDE[b] : ""}`).join("\n");
  const pts: string[] = [];
  for (const b of buckets) {
    for (const p of pointsIn(input.points, b)) {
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
    input.mode === "rapid" ? "This is a demo-day quick take: short, punchy, one or two sentences per section." : "",
    STYLE[input.style] ?? STYLE.dev,
    `Total length: about ${words} words across all sections.`,
    "",
    "Reply with ONE JSON object and nothing else, shaped exactly like:",
    '{"sections": {"<section id>": "<prose; separate paragraphs with a blank line>"}, "chapters": [{"t": "m:ss", "title": "..."}], "clips": [{"start": "m:ss", "end": "m:ss", "title": "short title", "why": "why this moment matters"}]}',
    "Use exactly these section ids:",
    sec,
    "chapters: 3–10 entries, the first at 0:00. clips: 3–8 moments of 5–60 seconds that the review cites.",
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

export interface ExegesisResult {
  sections: Record<string, string>;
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
  throw new Error("The AI's reply was not the JSON it was asked for. Press the button again — models slip up sometimes.");
}

export function parseExegesis(text: string, buckets: readonly string[], duration = Infinity): ExegesisResult {
  const v = extractJson(text) as { sections?: unknown; chapters?: unknown; clips?: unknown };
  if (!v || typeof v !== "object" || !v.sections || typeof v.sections !== "object")
    throw new Error("The AI's reply had no review sections. Press the button again.");
  const sections: Record<string, string> = {};
  for (const b of buckets) {
    const s = (v.sections as Record<string, unknown>)[b];
    if (typeof s === "string" && s.trim()) sections[b] = s.trim();
    else if (Array.isArray(s)) {
      const joined = s.map(String).join("\n").trim();
      if (joined) sections[b] = joined;
    }
  }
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
  return { sections, chapters, clips };
}

export interface MdNote { time: number; text: string; quote: string; shot: string | null }
export interface MdSection { label: string; prose: string; notes?: readonly MdNote[] }

/**
 * The review as plain Markdown, for people who want their own formatting.
 * `shotPath(name)` turns a screenshot into a relative link (null = leave images out).
 */
export function reviewMarkdown(
  title: string, verdict: string, who: string, score: string, sections: readonly MdSection[],
  opts: { kicker?: string; shotPath?: (name: string) => string | null } = {},
): string {
  const out = [`# ${title.trim() || "Untitled"} — review`];
  if (opts.kicker) out.push("", `*${opts.kicker}*`);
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
        const said = n.quote.trim() ? ` — *"${n.quote.trim()}"*` : "";
        out.push(`- \`[${fmtStamp(n.time)}]\` ${n.text.trim() || "(no note)"}${said}`);
        const path = n.shot && opts.shotPath ? opts.shotPath(n.shot) : null;
        if (path) out.push(`  ![${s.label} at ${fmtStamp(n.time)}](${path})`);
      }
    }
  }
  return out.join("\n") + "\n";
}

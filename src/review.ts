// Pure Assemble logic: review model, AI-draft prompt + response parsing, and the
// styled page renderer. No DOM, no Tauri, so `node --test` can exercise it
// (see review.test.mjs). Persisted as `review.json` in the session folder.
import { bucketLabel, bucketsFor, FULL_BUCKETS, RAPID_BUCKETS, type Mode, type Point } from "./points";

export interface SectionText {
  prose: string;
  /** true = this prose came from the AI draft and the user has not signed it off yet. */
  draft: boolean;
  /** The reviewer changed the AI's text, so filling again must not replace it. */
  edited?: boolean;
}

export interface ReviewFile {
  version: 1;
  verdict: string;
  who_for: string;
  /** Full mode only; never rendered or sent in rapid mode. Free text ("7/10", "B+"). */
  score: string;
  sections: Record<string, SectionText>;
  publish_state: "draft" | "exported" | "published";
  /** URL path segment on the site (`/<slug>/`); fixed at first export so the link stays stable. */
  slug: string;
  /** Public URL of the review, set after a successful Cloudflare Pages publish. */
  url: string;
  /** Paste-ready Itch comment (user-editable; never posted by the app). */
  itch_comment: string;
  /** The verdict line or "who it's for" came from the AI and is not checked yet. */
  ai_head?: boolean;
}

export function emptyReview(): ReviewFile {
  return {
    version: 1, verdict: "", who_for: "", score: "", sections: {}, publish_state: "draft", slug: "", url: "", itch_comment: "",
  };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function parseReview(json: string | null): ReviewFile {
  if (!json) return emptyReview();
  const raw = JSON.parse(json) as Partial<ReviewFile>;
  const sections: Record<string, SectionText> = {};
  if (raw.sections && typeof raw.sections === "object") {
    for (const [k, v] of Object.entries(raw.sections)) {
      if (v && typeof v === "object") sections[k] = { prose: str(v.prose), draft: v.draft === true, ...(v.edited === true ? { edited: true } : {}) };
    }
  }
  const ps = raw.publish_state;
  return {
    version: 1, verdict: str(raw.verdict), who_for: str(raw.who_for), score: str(raw.score), sections,
    publish_state: ps === "exported" || ps === "published" ? ps : "draft",
    slug: /^[a-z0-9][a-z0-9-]{0,63}$/.test(str(raw.slug)) ? str(raw.slug) : "",
    url: /^https?:\/\//.test(str(raw.url)) ? str(raw.url) : "",
    itch_comment: str(raw.itch_comment), ...(raw.ai_head === true ? { ai_head: true } : {}),
  };
}

const ORDER = [...FULL_BUCKETS, ...RAPID_BUCKETS].map((b) => b.id);

/** Buckets that get a section: those with points, current mode's order first, then any other-mode buckets. */
export function sectionBuckets(mode: Mode, points: readonly Point[], review?: Pick<ReviewFile, "sections"> | null, clips: readonly { bucket?: string }[] = []): string[] {
  const used = new Set(points.map((p) => p.bucket));
  for (const c of clips) if (c.bucket) used.add(c.bucket);
  if (review) for (const [b, s] of Object.entries(review.sections)) if (s.prose.trim()) used.add(b);
  const mine = bucketsFor(mode).map((b) => b.id).filter((id) => used.has(id));
  const rest = [...used].filter((id) => !mine.includes(id))
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 999) - (ORDER.indexOf(b) + 1 || 999));
  return [...mine, ...rest];
}

export function pointsIn(points: readonly Point[], bucket: string): Point[] {
  return points.filter((p) => p.bucket === bucket).sort((a, b) => a.time - b.time || a.order - b.order);
}

/** Section buckets that still hold unchecked AI work: a draft, or points the AI sorted there. */
export function unreviewedDrafts(review: ReviewFile, buckets: readonly string[], points: readonly Point[] = []): string[] {
  const ai = new Set(points.filter((p) => p.ai).map((p) => p.bucket));
  return buckets.filter((b) => ai.has(b) || (review.sections[b]?.draft && review.sections[b].prose.trim() !== ""));
}

// ---------- AI draft ----------

export const DRAFT_SYSTEM = [
  "You help a game reviewer turn their own review notes into a first-draft review in the style of",
  "Hardcore Gaming 101 and classic GameFAQs reviews: plain, specific, first person, conversational,",
  "concrete about what the player does and sees. No marketing language, no hype, no filler.",
  "Use ONLY what the notes say. Never invent mechanics, story details, names, numbers or opinions",
  "the notes do not contain; if a section's notes are thin, write a short section. Do not give scores.",
  "Each section gets 1-3 short paragraphs (separate paragraphs with a blank line), written so the",
  "sections read as one review in order. Keep the reviewer's own wording where it is good.",
  'Reply with JSON only: {"sections": {"<bucket id>": "<prose>", ...}} using exactly the bucket ids given.',
].join(" ");

export interface DraftInput {
  title: string;
  mode: Mode;
  verdict: string;
  who_for: string;
  points: readonly Point[];
}

export function fmtStamp(t: number): string {
  const s = Math.max(0, Math.floor(t));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

/** The user prompt: settings + every section's points. Only the buckets listed may come back. */
export function draftPrompt(input: DraftInput, buckets: readonly string[]): string {
  const out = [
    `Game: ${input.title || "(untitled)"}`,
    `Review mode: ${input.mode === "rapid" ? "rapid (demo-day quick take: hook, one mechanic, feel, verdict — keep it short)" : "full review"}`,
  ];
  if (input.verdict.trim()) out.push(`Reviewer's verdict wording: ${input.verdict.trim()}`);
  if (input.who_for.trim()) out.push(`Who it's for: ${input.who_for.trim()}`);
  out.push("", "Sections (bucket id — label), each with the reviewer's notes:");
  for (const b of buckets) {
    out.push("", `## ${b} — ${bucketLabel(b)}`);
    for (const p of pointsIn(input.points, b)) {
      const note = p.text.trim() || "(no note — use the quote)";
      out.push(`- [${fmtStamp(p.time)}] ${note}${p.quote.trim() ? ` (said while playing: "${p.quote.trim()}")` : ""}`);
    }
  }
  return out.join("\n");
}

/** Parse the model's JSON reply. Tolerates a ```json fence; keeps only requested buckets with non-empty strings. */
export function parseDraft(text: string, buckets: readonly string[]): Record<string, string> {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    throw new Error("the model's reply was not JSON");
  }
  const sec = (v as { sections?: unknown })?.sections;
  if (!sec || typeof sec !== "object") throw new Error("the model's reply has no \"sections\" object");
  const out: Record<string, string> = {};
  for (const b of buckets) {
    const s = (sec as Record<string, unknown>)[b];
    if (typeof s === "string" && s.trim()) out[b] = s.trim();
  }
  return out;
}

/**
 * Merge a draft into the review. Sections holding the user's own prose are never
 * overwritten; empty sections and still-unsigned draft sections are (re)filled and marked draft.
 */
export function applyDraft(review: ReviewFile, drafted: Record<string, string>): { filled: string[]; kept: string[] } {
  const filled: string[] = [], kept: string[] = [];
  for (const [b, prose] of Object.entries(drafted)) {
    const cur = review.sections[b];
    if (cur && cur.prose.trim() && (!cur.draft || cur.edited)) {
      kept.push(b);
      continue;
    }
    review.sections[b] = { prose, draft: true };
    filled.push(b);
  }
  return { filled, kept };
}

// ---------- the page readers see ----------

/** A saved clip, ready to play in the page. */
export interface PageClip {
  start: number;
  end: number;
  title: string;
  /** Section the reviewer chose; "" = the end of the page. Unset = the section that talks about that moment. */
  bucket?: string;
  src: string;
  poster?: string | null;
  width: number;
  height: number;
}

export interface PageInput {
  title: string;
  mode: Mode;
  review: ReviewFile;
  points: readonly Point[];
  /** Screenshot file name → URL (blob URL in the preview, data URL or relative path on export). */
  shotUrl: (name: string) => string | null;
  clips?: readonly PageClip[];
  /** True when a point quotes the game rather than the reviewer. */
  fromGame?: (p: Point) => boolean;
  /** Reading font as a URL; without it the page uses the reader's own serif font. */
  font?: string;
  event?: string;
  /** ISO date of the review. */
  date: string;
  /** For a website that collects pages: which review this is, and when this copy was made. */
  slug?: string;
  saved?: string;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Plain headings for readers. The app's own labels are for sorting. */
const HEADINGS: Record<string, string> = {
  overview: "Overview", feel: "Game feel", systems: "Gameplay", level: "Level design and pacing", graphics: "Graphics", audio: "Sound",
  story: "Story and writing", technical: "Performance", value: "Length and value", good: "The good", bad: "The bad", ugly: "The ugly",
  feedback: "Feedback", questions: "Open questions", "rapid-feel": "Feel",
};
export const pageHeading = (b: string) => HEADINGS[b] ?? bucketLabel(b).replace(/ \(rapid\)$/, "");

const INTRO = ["overview", "rapid-overview"];
const CLOCK = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}`;
/** `[16:09]`, `[1:05:42, 1:06:10]`, `[2:10-2:30]`, with the space before it. */
const STAMPS = new RegExp(String.raw`[ \t]*\[(${CLOCK}(?:\s*[,;–-]\s*${CLOCK})*)\]`, "g");
const secs = (c: string) => c.split(":").reduce((a, n) => a * 60 + Number(n), 0);
const stampsIn = (text: string) => [...text.matchAll(STAMPS)].flatMap((m) => m[1].match(new RegExp(CLOCK, "g"))!.map(secs));

/** Seconds between a time and a clip; 0 when the clip shows it (with a little slack at the ends). */
const gap = (c: { start: number; end: number }, t: number) => Math.max(0, c.start - 3 - t, t - c.end - 3);

/** The section each clip belongs to: the one that talks about that moment. null = no section does. */
export function placeClips(clips: readonly { start: number; end: number; bucket?: string }[], buckets: readonly string[], points: readonly Point[], review: Pick<ReviewFile, "sections">): (string | null)[] {
  const times = buckets.map((b) => [...points.filter((p) => p.bucket === b).map((p) => p.time), ...stampsIn(review.sections[b]?.prose ?? "")]);
  return clips.map((c) => {
    if (c.bucket === "" || (c.bucket && buckets.includes(c.bucket))) return c.bucket || null;
    let best: string | null = null, bestGap = 20, bestHits = 0;
    buckets.forEach((b, i) => {
      if (!times[i].length) return;
      const g = Math.min(...times[i].map((t) => gap(c, t))), hits = times[i].filter((t) => gap(c, t) === 0).length;
      const better = g < bestGap || (g === bestGap && (hits > bestHits || (hits === bestHits && best !== null && INTRO.includes(best))));
      if (better) { best = b; bestGap = g; bestHits = hits; }
    });
    return best;
  });
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function longDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m && MONTHS[+m[2] - 1] ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : "";
}

export const PAGE_CSS = `
:root{color-scheme:light dark;--bg:#fff8f8;--ink:#22191b;--soft:#524347;--line:#d7c1c6;--accent:#a2195a;--top:#ffd9e3;--top-ink:#3e001d;--unchecked:#ffe1ea}
@media (prefers-color-scheme:dark){:root{--bg:#191113;--ink:#f1dfe2;--soft:#d7c1c6;--line:#524347;--accent:#ffb0cb;--top:#5f1134;--top-ink:#ffd9e3;--unchecked:#3f2430}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:1.1875rem/1.65 Literata,Georgia,"Noto Serif",serif;overflow-wrap:break-word;-webkit-text-size-adjust:100%}
header>div,main,footer{max-width:43rem;margin:0 auto;padding-inline:1.25rem}
header{background:var(--top);color:var(--top-ink)}
header>div{padding-block:clamp(2.5rem,9vw,5rem) clamp(2rem,6vw,3rem)}
h1{font-size:clamp(2.25rem,8vw,3.75rem);line-height:1.08;font-weight:650;letter-spacing:-.02em;margin:0;text-wrap:balance}
.lede{font-size:1.375rem;line-height:1.45;margin:1rem 0 0}
dl{display:flex;flex-wrap:wrap;gap:1rem 2.5rem;margin:1.75rem 0 0}
dt{font-size:1rem;line-height:1.4;opacity:.85}dd{margin:0;font-weight:650}
main{padding-block:2.5rem 1rem}
section{scroll-margin-top:1rem}
section+section{margin-top:3.25rem}
h2{font-size:1.75rem;line-height:1.2;font-weight:650;letter-spacing:-.01em;margin:0 0 .75rem;text-wrap:balance}
p{margin:0 0 1.1em}
a{color:var(--accent);text-underline-offset:.15em}
figure{margin:1.75rem 0;scroll-margin-top:1rem}
video,img{display:block;width:100%;height:auto;max-height:80vh;border-radius:12px;object-fit:contain}
video{background:#000}
figcaption{font-size:1rem;line-height:1.5;color:var(--soft);margin-top:.6rem}
figcaption span{display:block;margin-top:.6rem}
figcaption q{display:block;font-size:.9375rem;font-style:italic;margin-top:.2rem}
details{margin:1.25rem 0;font-size:1.0625rem}
summary{cursor:pointer;color:var(--accent);padding:.6rem 0;width:fit-content}
summary:focus-visible,a:focus-visible,video:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:4px}
.toc{margin:0 0 2.25rem}
ul{list-style:none;margin:0;padding:0}
.toc a{display:block;padding:.45rem 0}
.moments li{padding:.75rem 0;border-top:1px solid var(--line)}
.moments q{display:block;color:var(--soft);font-style:italic}
.unchecked{background:var(--unchecked);border-radius:12px;padding:.75rem 1rem;margin-inline:-1rem}
.unchecked>:last-child{margin-bottom:0}
footer{padding-block:2rem 3rem;font-size:1rem;color:var(--soft)}
@media (min-width:46rem){.toc ul{columns:2;column-gap:2rem}}
`;

export function pageHead(title: string, font?: string, about: Record<string, string | undefined> = {}): string {
  const meta = Object.entries(about).map(([k, v]) => (v ? `<meta name="aggy:${k}" content="${esc(v)}">` : "")).join("");
  const face = font ? `@font-face{font-family:Literata;src:url("${esc(font)}") format("woff2");font-weight:200 900;font-display:swap}` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${meta}<style>${face}${PAGE_CSS}</style></head>`;
}

/** The whole review as one self-contained HTML page (no scripts). */
export function renderPage(input: PageInput): string {
  const { review, mode } = input;
  const buckets = sectionBuckets(mode, input.points, review, input.clips);
  const title = input.title.trim() || "Untitled";
  const drafts = unreviewedDrafts(review, buckets, input.points);
  const clips = [...(input.clips ?? [])].sort((a, b) => a.start - b.start);
  const home = placeClips(clips, buckets, input.points, review);

  const said = (p: Point) => (p.quote.trim() ? `<q>${esc(p.quote.trim())}</q>${input.fromGame?.(p) ? " (from the game)" : ""}` : "");
  /** What goes under a picture or clip: its caption, then the words said at that moment in smaller text. */
  const caption = (title: string, moments: readonly Point[]) => {
    const own = moments.filter((p) => !p.text.trim() || p.text.trim() === title), more = moments.filter((p) => !own.includes(p));
    const html = esc(title) + own.map(said).join("") + more.map((p) => `<span>${esc(p.text.trim())}${said(p)}</span>`).join("");
    return html ? `<figcaption>${html}</figcaption>` : "";
  };
  const clipFigure = (i: number, moments: readonly Point[] = []) => {
    const c = clips[i];
    return `<figure id="clip-${i + 1}"><video controls playsinline preload="metadata" width="${c.width}" height="${c.height}"${c.poster ? ` poster="${esc(c.poster)}"` : ""} src="${esc(c.src)}"${c.title.trim() ? ` aria-label="${esc(c.title.trim())}"` : ""}>Your browser can't play this clip.</video>${caption(c.title.trim(), moments)}</figure>`;
  };
  // Readers don't have the recording, so a bare time means nothing to them. Link the ones a clip elsewhere on the page shows.
  const prose = (b: string, text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => {
    let out = "", at = 0;
    for (const m of p.matchAll(STAMPS)) {
      const ts = stampsIn(m[0]), i = clips.findIndex((c, n) => home[n] !== b && ts.some((t) => gap(c, t) === 0));
      out += esc(p.slice(at, m.index)) + (i >= 0 ? ` (<a href="#clip-${i + 1}">watch the clip</a>)` : "");
      at = m.index + m[0].length;
    }
    return `<p>${(out + esc(p.slice(at))).trim().replace(/\n/g, "<br>")}</p>`;
  }).join("\n");

  const sections = buckets.map((b) => {
    const s = review.sections[b], text = s?.prose.trim() ? prose(b, s.prose) : "";
    const pts = pointsIn(input.points, b);
    const shots = pts.map((p) => {
      const url = p.screenshot ? input.shotUrl(p.screenshot) : null;
      return url ? `<figure><img src="${esc(url)}" alt="${esc(p.text.trim() || `Screenshot of ${title}`)}" loading="lazy">${caption(p.text.trim(), [p])}</figure>` : "";
    }).filter(Boolean);
    // A moment goes under its own screenshot, else under the clip that shows it. Only the rest need a list.
    const here = clips.map((_, i) => i).filter((i) => home[i] === b), under = new Map<number, Point[]>(here.map((i) => [i, []]));
    const rest = pts.filter((p) => {
      if (!(p.text.trim() || p.quote.trim()) || (p.screenshot && input.shotUrl(p.screenshot))) return false;
      const i = here.find((n) => gap(clips[n], p.time) === 0);
      if (i !== undefined) under.get(i)!.push(p);
      return i === undefined;
    });
    const items = rest.map((p) => `<li>${esc(p.text.trim())} ${said(p)}</li>`);
    const list = items.length ? `<ul class="moments">\n${items.join("\n")}\n</ul>` : "";
    // Written sections keep their moments folded away. A section with no writing shows them.
    const moments = !list ? "" : text ? `<details><summary>${items.length} moment${items.length === 1 ? "" : "s"} from the recording</summary>${list}</details>` : list;
    const media = here.map((i) => clipFigure(i, under.get(i)));
    const unchecked = drafts.includes(b);
    return `<section id="${esc(b)}"${INTRO.includes(b) ? ` aria-label="${esc(pageHeading(b))}"` : ""}>
${[INTRO.includes(b) ? "" : `<h2>${esc(pageHeading(b))}</h2>`, text && unchecked ? `<div class="unchecked">${text}</div>` : text, ...media, ...shots, moments].filter(Boolean).join("\n")}
</section>`;
  });
  const loose = clips.map((_, i) => (home[i] === null ? clipFigure(i) : "")).filter(Boolean);
  if (loose.length) sections.push(`<section id="clips">\n<h2>${loose.length === clips.length ? "Clips" : "More clips"}</h2>\n${loose.join("\n")}\n</section>`);

  const jump = [...buckets.filter((b) => !INTRO.includes(b)).map((b) => [b, pageHeading(b)]), ...(loose.length ? [["clips", loose.length === clips.length ? "Clips" : "More clips"]] : [])];
  const facts = [
    mode === "full" && review.score.trim() ? ["Score", review.score.trim()] : null,
    review.who_for.trim() ? ["Who it's for", review.who_for.trim()] : null,
    input.event?.trim() ? ["Played at", input.event.trim()] : null,
    longDate(input.date) ? [mode === "rapid" ? "Quick take" : "Reviewed", longDate(input.date)] : null,
  ].filter((f): f is string[] => !!f);

  return `${pageHead(`${title} review`, input.font, { slug: input.slug, date: input.date, saved: input.saved })}
<body>
<header><div>
<h1>${esc(title)}</h1>
${review.verdict.trim() ? `<p class="lede">${esc(review.verdict.trim())}</p>\n` : ""}${facts.length ? `<dl>${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>\n` : ""}</div></header>
<main>
${drafts.length ? `<p class="unchecked">Not finished: ${drafts.length === 1 ? "1 section still needs" : `${drafts.length} sections still need`} your check.</p>\n` : ""}${jump.length > 4 ? `<details class="toc"><summary>Jump to a section</summary><ul>${jump.map(([id, t]) => `<li><a href="#${esc(id)}">${esc(t)}</a></li>`).join("")}</ul></details>\n` : ""}${sections.join("\n") || "<p>Nothing written yet.</p>"}
</main>
<footer>Made with Aggy Exegesis</footer>
</body></html>`;
}

// Pure Assemble logic: review model, AI-draft prompt + response parsing, and the
// styled page renderer. No DOM, no Tauri, so `node --test` can exercise it
// (see review.test.mjs). Persisted as `review.json` in the session folder.
import { face, mood, parseSignoff, signoffHtml, SIGNOFF_CSS, type Signoff } from "./signoff";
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
  /** The picture at the top of the page: a file kept beside the screenshots. */
  cover?: string;
  /** The moment that picture was taken from. Its own picture then isn't shown a second time. */
  cover_from?: string;
  signoff?: Signoff;
  /** Addresses this review had before. They send people to the one it has now. */
  was?: string[];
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
  const ps = raw.publish_state, slugLike = (v: unknown) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(str(v));
  const signoff = parseSignoff(raw.signoff), was = (Array.isArray(raw.was) ? raw.was : []).filter(slugLike) as string[];
  return {
    version: 1, verdict: str(raw.verdict), who_for: str(raw.who_for), score: str(raw.score), sections,
    publish_state: ps === "exported" || ps === "published" ? ps : "draft",
    slug: /^[a-z0-9][a-z0-9-]{0,63}$/.test(str(raw.slug)) ? str(raw.slug) : "",
    url: /^https?:\/\//.test(str(raw.url)) ? str(raw.url) : "",
    itch_comment: str(raw.itch_comment), ...(raw.ai_head === true ? { ai_head: true } : {}),
    ...(str(raw.cover) ? { cover: str(raw.cover), ...(str(raw.cover_from) ? { cover_from: str(raw.cover_from) } : {}) } : {}),
    ...(Object.keys(signoff).length ? { signoff } : {}), ...(was.length ? { was } : {}),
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
  /** The moment it shows. It takes the place of that moment's picture. */
  point?: string;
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
  /** The heavy face for headings and captions. */
  display?: string;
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

const INTRO = ["overview", "rapid-overview"], SPREAD = ["good", "bad", "ugly"];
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
:root{color-scheme:light dark;--page:60rem;--bg:#fff8f8;--ink:#22191b;--soft:#5b494e;--line:#e6d0d6;--accent:#a2195a;--top:#ffd9e3;--top-ink:#3e001d;--unchecked:#ffe1ea;--hot:#d81b60;--plate:#160a11;--strip:#f3dbe2;--strip2:#e9c9d3;--head:Archivo,"Arial Narrow",Arial,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#191113;--ink:#f1dfe2;--soft:#d7c1c6;--line:#46353a;--accent:#ffb0cb;--top:#5f1134;--top-ink:#ffd9e3;--unchecked:#3f2430;--plate:#4a2433;--strip:#34232a;--strip2:#432d36}}
*{box-sizing:border-box}
body{margin:0;overflow-x:clip;background:var(--bg);color:var(--ink);font:1.1875rem/1.7 Literata,Georgia,"Noto Serif",serif;overflow-wrap:break-word;-webkit-text-size-adjust:100%}
header>div{max-width:74rem;margin:0 auto;padding:1.75rem clamp(1.25rem,4vw,2.5rem) clamp(1.5rem,3vw,2.25rem)}
header{background:var(--top);color:var(--top-ink)}
.title{margin-top:clamp(1rem,3vw,2rem);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.5rem clamp(1rem,4vw,3rem);align-items:end}
.title>:is(h1,.lede,dl):not(:has(~.score)){grid-column:1/-1}
h1{font:900 clamp(2.75rem,9vw,7rem)/.92 var(--head);letter-spacing:-.035em;word-spacing:.08em;margin:0;text-wrap:balance}
.lede{grid-column:1;font-size:clamp(1.25rem,2.4vw,1.75rem);line-height:1.35;font-style:italic;margin:.9rem 0 0;max-width:36rem;text-wrap:balance}
.score{grid-column:2;grid-row:1/3;align-self:end;margin:0;padding:.14em .28em .16em .24em;background:var(--hot);color:#fff;border-radius:0 .32em 0 0;font:900 clamp(3.5rem,10vw,8rem)/.9 var(--head);letter-spacing:-.04em}
.score small{margin-left:.08em;font-size:.32em;font-weight:700;letter-spacing:0}
.score.words{font-size:clamp(1.5rem,4vw,2.5rem);line-height:1.1;letter-spacing:-.02em}
dl{grid-column:1/-1;display:flex;flex-wrap:wrap;margin:1.5rem 0 0;font-size:1rem;line-height:1.4}
dl div{flex:1 1 auto;padding:.4rem .9rem;background:var(--strip);color:var(--ink)}dl div:nth-child(even){background:var(--strip2)}
dt{display:inline;font:750 1rem/1.4 var(--head)}dt::after{content:": "}dd{display:inline;margin:0}
.cover{margin:0;padding-inline:clamp(0rem,4vw,2.5rem);background:linear-gradient(var(--top) clamp(6rem,20vw,16rem),transparent 0)}
.cover img{max-width:69rem;margin-inline:auto;max-height:none}
.cover figcaption{max-width:69rem;margin-inline:auto}
@media (max-width:40rem){.cover{padding:0}.cover figcaption{padding-inline:1.25rem}dl div{flex-basis:100%}}
main>*,footer{max-width:40rem;margin-inline:auto}
main{padding:clamp(2.5rem,6vw,4.5rem) 1.25rem 1rem}
footer{max-width:42.5rem;padding:4rem 1.25rem 3rem;font-size:1rem;color:var(--soft)}
section{display:flow-root;scroll-margin-top:1.5rem}
section+section,section+.spread,.spread+section{margin-top:clamp(2.75rem,5vw,3.75rem)}
h2{font:850 clamp(1.875rem,3.4vw,2.5rem)/1.05 var(--head);letter-spacing:-.02em;word-spacing:.08em;margin:0 0 .75rem;text-wrap:balance}
.text>:last-child{margin-bottom:0}
p{margin:0 0 1em}
#overview .text,#rapid-overview .text{font-size:1.3125rem;line-height:1.6}
#overview .text>p:first-of-type::first-letter,#rapid-overview .text>p:first-of-type::first-letter{float:left;font:900 4.500em/.74 var(--head);color:var(--hot);padding:.07em .08em 0 0}
#verdict .text{font-size:1.3125rem;line-height:1.55}
a{color:var(--accent);text-underline-offset:.15em}
.toc{margin-top:2.5rem;margin-bottom:2.75rem;padding-block:1rem;border-block:1px solid var(--line);font:700 1rem/1.9 var(--head)}
.toc a{white-space:nowrap;margin-right:.9rem}
ul{list-style:none;margin:0;padding:0}
.text ul,.text ol{margin:0 0 1em;padding-left:1.25rem}.text ul{list-style:disc}
.text li{margin-bottom:.5em;padding-left:.25rem}.text li::marker{color:var(--accent)}
figure{margin:1.75rem 0;min-width:0;scroll-margin-top:1.5rem}
section>figure:last-child,.row:last-child{margin-bottom:0}
video,img{display:block;width:100%;height:auto;max-height:80vh;object-fit:contain}
figure :is(video,img){border:2px solid var(--plate)}
:is(.wide,.cover) :is(video,img){border:clamp(.4rem,1vw,.7rem) solid var(--hot);border-radius:0 clamp(1.75rem,5vw,3.5rem) 0 0}
:is(.wide,.cover) img{border-bottom-left-radius:clamp(1.75rem,5vw,3.5rem)}
video{background:#000}
.zoom{display:block;width:100%;padding:0;border:0;background:none;cursor:zoom-in}
figcaption{max-width:40rem;font:750 1rem/1.35 var(--head);margin-top:.6rem;text-wrap:pretty}
figcaption span{display:block;margin-top:.6rem}
figcaption q,.moments q{display:block;font:italic 400 .9375rem/1.45 Literata,Georgia,serif;color:var(--soft);margin-top:.2rem}
.row{display:grid;gap:1.5rem;margin:1.75rem 0}
.row:is(.three,.four){gap:1.5rem .75rem;border-top:.5rem solid var(--hot)}.row.four figcaption{font-size:.9375rem}
.row figure{margin:0}
details{margin:1.5rem 0 0;font-size:1rem}
summary{cursor:pointer;color:var(--accent);padding:.6rem 0;width:fit-content}
summary:focus-visible,a:focus-visible,video:focus-visible,.zoom:focus-visible,dialog button:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:6px}
.moments li{padding:.75rem 0;border-top:1px solid var(--line)}
#verdict{border:2px solid var(--plate);border-top:0;border-left:0;border-radius:0 0 2rem 0;padding:0 1.25rem 1.5rem 0}
#verdict h2{margin:0 -1.25rem 1.25rem 0;padding:.35em .5em .4em;background:var(--hot);color:#fff;border-radius:0 0 0 .5em}
.mug{float:right;width:clamp(6.5rem,22vw,9rem);margin:.25rem 0 .75rem 1.25rem;border:.45rem solid var(--hot);border-radius:50%;overflow:hidden;shape-outside:circle()}.mug svg{display:block}
.spine{display:none}
.unchecked{background:var(--unchecked);border-radius:12px;padding:.75rem 1rem;margin-inline:-1rem}
dialog{width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:clamp(1rem,3vw,2.5rem);border:0;background:rgba(20,8,13,.96);color:#fff}
dialog[open]{display:grid;grid-template-rows:minmax(0,1fr) auto auto;gap:1rem;justify-items:center}
dialog img{width:auto;max-width:100%;max-height:100%;align-self:center}
dialog p{margin:0;max-width:40rem;text-align:center;font-size:1rem}dialog q{display:block;font-style:italic;opacity:.85}
dialog div{display:flex;gap:.75rem}
dialog button{min-height:44px;padding:0 1.25rem;border:1px solid rgba(255,255,255,.4);border-radius:99px;background:none;color:inherit;font:inherit;font-size:1rem;cursor:pointer}
@media (min-width:40.01rem){
.side{float:right;width:46%;margin:.45rem 0 1rem 1.75rem}
.side.left{float:left;margin:.45rem 1.75rem 1rem 0}
.row{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (min-width:68rem){
.wide,.row,main>.signoff{position:relative;left:50%;width:min(60rem,100vw - 5rem);max-width:none;transform:translateX(-50%)}
main>.signoff{left:auto;transform:none;width:auto;max-width:60rem}
.row.three,.row.four{grid-template-columns:repeat(3,minmax(0,1fr))}.row.four{grid-template-columns:repeat(4,minmax(0,1fr))}
.side{width:21rem;margin-right:-10rem}.side.left{margin-left:-10rem}
.side figcaption{font-size:.9375rem}
.spread{max-width:60rem;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 2.5rem}.spread.n3{grid-template-columns:repeat(3,minmax(0,1fr))}
.spread section+section{margin:0}.spread h2{padding:.35em .5em .4em;background:var(--plate);color:#fff;border-radius:0 .5em 0 0;font-size:1.75rem}
.spread .text{font-size:1.0625rem;line-height:1.6}
.spread>.row{grid-column:1/-1;grid-row:2;left:0;width:auto;transform:none;margin-top:2.5rem}
}
@media (min-width:80rem){
body{padding-left:5rem}header,.cover{margin-left:-5rem;padding-left:5rem}.cover{padding-left:7.5rem}
.spine{display:block;position:fixed;z-index:1;left:1rem;top:1rem;bottom:1rem;width:3rem;background:var(--hot);border:2px solid var(--plate);border-radius:0 1.5rem 1.5rem 1.5rem}
.spine b{position:absolute;left:.55rem;right:.55rem;top:.55rem;height:15rem;padding:1.1rem 0;border-radius:99px;background:var(--plate);color:#fff;writing-mode:vertical-rl;transform:rotate(180deg);display:flex;align-items:center;justify-content:flex-end;font:750 1.0625rem/1 var(--head);letter-spacing:.02em;white-space:nowrap}
@supports (animation-timeline:scroll()){.spine b{animation:read linear both;animation-timeline:scroll()}}
}
@keyframes read{from{top:.55rem}to{top:calc(100% - 15.55rem)}}
@media print{.spine{display:none}}
@media (max-width:40rem){
.row:has(figure+figure){display:flex;gap:1rem;overflow-x:auto;scroll-snap-type:x mandatory;margin-inline:-1.25rem;padding:0 1.25rem .75rem;scroll-padding-inline:1.25rem}
.row:has(figure+figure) figure{flex:0 0 82%;scroll-snap-align:start}
.spread section+section,.spread>.row{margin-top:2.75rem}
section:has(>.side){display:flex;flex-direction:column}.side{order:1}.side~:is(figure,.row,details){order:2}
}
${SIGNOFF_CSS}`;

/** The black slot in the spine moves down as you read, and says which section you are in. */
const SPINE_JS = `(()=>{const l=document.querySelector(".spine b"),H=[...document.querySelectorAll("main h2")],T=l.textContent;let q=0;const f=()=>{q=0;let t=T;for(const h of H)if(h.getBoundingClientRect().top<innerHeight*.4)t=h.textContent;if(l.textContent!==t)l.textContent=t};addEventListener("scroll",()=>{q||=requestAnimationFrame(f)},{passive:true});f()})()`;

/** Pictures open large, with the arrow keys to go through them. Without scripts they are just pictures. */
const PAGE_JS = `(()=>{const I=[...document.querySelectorAll("main figure img")];if(!I.length||!window.HTMLDialogElement)return;const e=(t,x)=>Object.assign(document.createElement(t),x),d=e("dialog",{ariaLabel:"Picture"}),g=e("img",{alt:""}),c=e("p"),r=e("div");let n=0;const show=i=>{n=(i+I.length)%I.length;g.src=I[n].currentSrc||I[n].src;g.alt=I[n].alt;c.innerHTML=I[n].closest("figure").querySelector("figcaption")?.innerHTML||""},b=(t,f)=>r.append(e("button",{type:"button",textContent:t,onclick:f}));if(I.length>1)b("Previous",()=>show(n-1));b("Close",()=>d.close());if(I.length>1)b("Next",()=>show(n+1));d.append(g,c,r);document.body.append(d);d.onclick=v=>{if(v.target===d||v.target===g)d.close()};d.onkeydown=v=>{if(v.key==="ArrowRight")show(n+1);if(v.key==="ArrowLeft")show(n-1)};I.forEach((m,i)=>{const z=e("button",{type:"button",className:"zoom",ariaLabel:"Open picture: "+m.alt});m.replaceWith(z);z.append(m);z.onclick=()=>{show(i);d.showModal();r.lastChild.focus()}})})()`;

export function pageHead(title: string, font?: string, about: Record<string, string | undefined> = {}, display?: string): string {
  const meta = Object.entries(about).map(([k, v]) => (v ? `<meta name="aggy:${k}" content="${esc(v)}">` : "")).join("");
  const text = font ? `@font-face{font-family:Literata;src:url("${esc(font)}") format("woff2");font-weight:200 900;font-display:swap}` : "", heads = display ? `@font-face{font-family:Archivo;src:url("${esc(display)}") format("woff2");font-weight:650 900;font-display:swap}` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${meta}<style>${text}${heads}${PAGE_CSS}</style></head>`;
}

/** Paragraphs and lists. Lines that start with "- ", "* ", "• " or "1. " are a list, even straight after a sentence. */
export function textBlocks(text: string): ({ p: string } | { tag: "ul" | "ol"; items: string[] })[] {
  const out: ({ p: string } | { tag: "ul" | "ol"; items: string[] })[] = [];
  for (const part of text.split(/\n\s*\n/)) {
    let fresh = true;
    for (const raw of part.split("\n")) {
      const line = raw.trim(); if (!line) continue;
      const m = /^(?:([-*•–])|\d{1,2}[.)])\s+(.+)$/.exec(line), last = out[out.length - 1];
      if (m) {
        const tag = m[1] ? "ul" as const : "ol" as const;
        if (last && "items" in last && last.tag === tag) last.items.push(m[2]); else out.push({ tag, items: [m[2]] });
      } else if (!fresh && last && "p" in last) last.p += "\n" + line;
      else out.push({ p: line });
      fresh = false;
    }
  }
  return out;
}

/** The whole review as one HTML page. */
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
  const clipFigure = (i: number, title: string, moments: readonly Point[] = []) => {
    const c = clips[i];
    return `<figure id="clip-${i + 1}"><video controls playsinline preload="metadata" width="${c.width}" height="${c.height}"${c.poster ? ` poster="${esc(c.poster)}"` : ""} src="${esc(c.src)}"${c.title.trim() ? ` aria-label="${esc(c.title.trim())}"` : ""}>Your browser can't play this clip.</video>${caption(title, moments)}</figure>`;
  };
  // Readers don't have the recording, so a bare time means nothing to them. Link the ones a clip elsewhere on the page shows.
  const inline = (b: string, p: string) => {
    let out = "", at = 0;
    for (const m of p.matchAll(STAMPS)) {
      const ts = stampsIn(m[0]), i = clips.findIndex((c, n) => home[n] !== b && ts.some((t) => gap(c, t) === 0));
      out += esc(p.slice(at, m.index)) + (i >= 0 ? ` (<a href="#clip-${i + 1}">watch the clip</a>)` : "");
      at = m.index + m[0].length;
    }
    return (out + esc(p.slice(at))).trim();
  };
  const prose = (b: string, text: string) => textBlocks(text).map((x) =>
    "items" in x ? `<${x.tag}>${x.items.map((i) => `<li>${inline(b, i)}</li>`).join("")}</${x.tag}>` : `<p>${inline(b, x.p).replace(/\n/g, "<br>")}</p>`).join("\n");

  const score = mode === "full" ? review.score.trim() : "", num = /^(\d{1,2}(?:[.,]\d)?)(?:\s*\/\s*(\d+))?$/.exec(score);
  const top = num ? +(num[2] ?? 10) : 0, out5 = num && top ? (parseFloat(num[1].replace(",", ".")) / top) * 5 : 0;
  const scoreHtml = !score ? "" : num ? `<p class="score" aria-label="Score: ${esc(score)}">${esc(num[1])}${num[2] || parseFloat(num[1]) <= 10 ? `<small>/${num[2] ?? 10}</small>` : ""}</p>` : `<p class="score${score.length > 4 ? " words" : ""}">${esc(score)}</p>`;
  const cover = review.cover ? input.shotUrl(review.cover) : null;
  const byPoint = new Map(clips.flatMap((c, i) => (c.point ? [[c.point, i] as const] : [])));
  const coverOf = cover ? input.points.find((p) => p.id === review.cover_from && !byPoint.has(p.id)) : undefined;
  const parts = buckets.map((b) => {
    const s = review.sections[b], text = s?.prose.trim() ? prose(b, s.prose) : "";
    const pts = pointsIn(input.points, b), here = clips.map((_, i) => i).filter((i) => home[i] === b);
    // Each moment shows once: as its clip, inside another clip that covers it, or as its picture. The rest are a list.
    const under = new Map<number, Point[]>(here.map((i) => [i, []])), shots: { t: number; html: string }[] = [], rest: Point[] = [];
    for (const p of pts) {
      if (cover && p.id === review.cover_from && !byPoint.has(p.id)) continue; // it is under the picture at the top
      const i = byPoint.get(p.id) ?? here.find((n) => p.time >= clips[n].start && p.time <= clips[n].end), url = p.screenshot ? input.shotUrl(p.screenshot) : null;
      if (i !== undefined && under.has(i)) under.get(i)!.push(p);
      else if (url) shots.push({ t: p.time, html: `<figure><img src="${esc(url)}" alt="${esc(p.text.trim() || `Screenshot of ${title}`)}" loading="lazy">${caption(p.text.trim(), [p])}</figure>` });
      else if (p.text.trim() || p.quote.trim()) rest.push(p);
    }
    const films = here.map((i) => {
      const own = under.get(i)!, mine = own.find((p) => p.id === clips[i].point);
      return { t: clips[i].start, html: clipFigure(i, mine?.text.trim() || clips[i].title.trim(), mine ? [mine, ...own.filter((p) => p !== mine)] : own) };
    });
    const list = rest.map((p) => `<li>${esc(p.text.trim())} ${said(p)}</li>`);
    return { b, text, films: films.map((x) => x.html), shots: shots.sort((x, y) => x.t - y.t).map((x) => x.html), rest: list };
  });
  const as = (cls: string, html: string) => html.replace("<figure", `<figure class="${cls}"`);
  const row = (figs: readonly string[]) => (figs.length === 1 ? as("wide", figs[0]) : figs.length ? `<div class="row${[4, 7, 8, 11, 12].includes(figs.length) ? " four" : figs.length > 2 ? " three" : ""}">${figs.join("\n")}</div>` : "");
  type Part = (typeof parts)[number];
  // Written sections keep moments without a picture folded away. A section with no writing shows them.
  const folded = (x: Part) => { const ul = `<ul class="moments">\n${x.rest.join("\n")}\n</ul>`; return !x.rest.length ? "" : x.text ? `<details><summary>${x.rest.length} moment${x.rest.length === 1 ? "" : "s"} from the recording</summary>${ul}</details>` : ul; };
  const open = (b: string) => `<section id="${esc(b)}"${INTRO.includes(b) ? ` aria-label="${esc(pageHeading(b))}"` : ""}>`;
  const heading = (b: string) => (INTRO.includes(b) ? "" : `<h2>${esc(pageHeading(b))}</h2>`);
  const words = (x: Part, html = x.text) => (html ? `<div class="text${drafts.includes(x.b) ? " unchecked" : ""}">${html}</div>` : "");
  let left = false, big = false;
  /** Laid out like an article: a picture set into the text, a clip across the column or wider, the others in a row. */
  const essay = (x: Part) => {
    const shots = [...x.shots], films = [...x.films];
    // One picture can sit beside the words when there are enough of them to run around it.
    const beside = x.text.length > 220 && (shots.length === 1 || (films.length && shots.length % 3 === 1)) ? as((left = !left) ? "side" : "side left", shots.shift()!) : "";
    const lead = films.shift(), leadHtml = lead ? ((big = !big) ? as("wide", lead) : lead) : "";
    // A long section carries on after its clip.
    const cut = x.text.indexOf("</p>") + 4, split = leadHtml && !drafts.includes(x.b) && cut > 4 && x.text.length - cut > 300;
    const mug = x.b === "verdict" && out5 ? `<div class="mug">${face(mood(out5))}</div>` : "";
    const body = split ? `${words(x, x.text.slice(0, cut))}\n${leadHtml}\n${words(x, x.text.slice(cut).trim())}` : `${words(x)}\n${leadHtml}`;
    return `${open(x.b)}\n${[heading(x.b), mug, beside, body.trim(), row([...films, ...shots]), folded(x)].filter(Boolean).join("\n")}\n</section>`;
  };
  /** The good, the bad and the ugly stand next to each other, with their other pictures in one row below. */
  const spread = (xs: readonly Part[]) => {
    const more: string[] = [];
    const cols = xs.map((x) => { const [lead, ...others] = [...x.films, ...x.shots]; more.push(...others); return `${open(x.b)}\n${[heading(x.b), lead ?? "", words(x), folded(x)].filter(Boolean).join("\n")}\n</section>`; });
    return `<div class="spread n${xs.length}">${cols.join("\n")}${more.length ? `\n${more.length === 1 ? `<div class="row">${more[0]}</div>` : row(more)}` : ""}</div>`;
  };
  const sections: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let j = i; while (j < parts.length && SPREAD.includes(parts[j].b) && parts[j].text) j++;
    if (j - i >= 2) { sections.push(spread(parts.slice(i, j))); i = j - 1; } else sections.push(essay(parts[i]));
  }
  const loose = clips.map((c, i) => (home[i] === null ? clipFigure(i, c.title.trim()) : "")).filter(Boolean);
  if (loose.length) sections.push(`<section id="clips">\n<h2>${loose.length === clips.length ? "Clips" : "More clips"}</h2>\n${row(loose)}\n</section>`);

  const jump = [...buckets.filter((b) => !INTRO.includes(b)).map((b) => [b, pageHeading(b)]), ...(loose.length ? [["clips", loose.length === clips.length ? "Clips" : "More clips"]] : [])];
  const toc = jump.length > 4 ? `<nav class="toc" aria-label="Sections">${jump.map(([id, t]) => `<a href="#${esc(id)}">${esc(t)}</a>`).join(" ")}</nav>` : "";
  const first = INTRO.includes(buckets[0] ?? "") ? sections.shift() : ""; // the opening comes before the list of sections
  const facts = [
    review.who_for.trim() ? ["Who it's for", review.who_for.trim()] : null,
    input.event?.trim() ? ["Played at", input.event.trim()] : null,
    longDate(input.date) ? [mode === "rapid" ? "Quick take" : "Reviewed", longDate(input.date)] : null,
  ].filter((f): f is string[] => !!f);

  return `${pageHead(`${title} review`, input.font, { slug: input.slug, was: review.was?.join(" "), date: input.date, saved: input.saved }, input.display)}
<body>
<div class="spine" aria-hidden="true"><b>Review</b></div>
<header><div>
<div class="title"><h1>${esc(title).replace(/ ([-–—]) /g, "\u00a0$1 ")}</h1>
${review.verdict.trim() ? `<p class="lede">${esc(review.verdict.trim())}</p>` : ""}${scoreHtml}
${facts.length ? `<dl>${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>\n` : ""}</div></div></header>
${cover ? `<figure class="cover"><img src="${esc(cover)}" alt="${esc(title)}">${caption(coverOf?.text.trim() ?? "", coverOf ? [coverOf] : [])}</figure>\n` : ""}<main>
${drafts.length ? `<p class="unchecked">Not finished: ${drafts.length === 1 ? "1 section still needs" : `${drafts.length} sections still need`} your check.</p>\n` : ""}${[first, toc, ...sections, signoffHtml(review.signoff ?? {}, num ? [num[1], num[2] || parseFloat(num[1]) <= 10 ? String(num[2] ?? 10) : ""] : undefined)].filter(Boolean).join("\n") || "<p>Nothing written yet.</p>"}
</main>
<footer>Made with Aggy Exegesis</footer>
<script>${SPINE_JS}</script>
${/<img /.test([first, ...sections].join("")) ? `<script>${PAGE_JS}</script>\n` : ""}</body></html>`;
}

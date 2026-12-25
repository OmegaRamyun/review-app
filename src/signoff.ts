// The strip of little faces at the end of a review: one mark out of 5 for each part of the game.
// The faces are drawn here, so a page needs no extra files.
export const MARKS = [["graphics", "Graphics"], ["sound", "Sound"], ["control", "Control"], ["fun", "Fun"]] as const;
export type MarkId = (typeof MARKS)[number][0];
export const CHALLENGES = [["beginner", "BEG.", "Beginner"], ["intermediate", "INT.", "Intermediate"], ["advanced", "ADV.", "Advanced"], ["expert", "EXP.", "Expert"]] as const;
export type Challenge = (typeof CHALLENGES)[number][0];
export type Signoff = Partial<Record<MarkId, number>> & { challenge?: Challenge };

export function parseSignoff(v: unknown): Signoff {
  const raw = (v && typeof v === "object" ? v : {}) as Record<string, unknown>, out: Signoff = {};
  for (const [id] of MARKS) { const n = Math.round(Number(raw[id]) * 2) / 2; if (n >= 0.5 && n <= 5) out[id] = n; }
  const c = CHALLENGES.find(([id]) => id === raw.challenge); if (c) out.challenge = c[0];
  return out;
}
/** 1 = bored, 5 = blown away. A half mark keeps the lower face, so 5 stays special. */
export const mood = (mark: number): number => Math.max(1, Math.min(5, Math.floor(mark)));

const TILE = ["#94a9c9", "#9fd3bd", "#f4e07c", "#ffab4a", "#ff4f79"];
const HAIR = "#ff86ba", INK = "#22101a";
const lens = (x: number, inner: string) => `<circle cx="${x}" cy="56" r="11.5" fill="#fff"/>${inner}`;
const dot = (x: number, y: number, r = 3) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${INK}" stroke="none"/>`;
const star = (x: number) => `<path d="M${x} 47.500l2.500 5.600 6 .7-4.500 4.100 1.300 6-5.300-3.100-5.300 3.100 1.300-6-4.500-4.100 6-.7z" fill="#ff4f79" stroke-width="1.500"/>`;
const EYES = [
  (x: number) => `<path d="M${x - 11} 55h22" fill="none"/>${dot(x, 59.5, 2.6)}`,
  (x: number) => `<path d="M${x - 9} 50.500h18" fill="none"/>${dot(x + 2, 57)}`,
  (x: number) => dot(x, 56, 3.4),
  (x: number) => `<path d="M${x - 6} 58.500q6-8 12 0" fill="none"/>`,
  star,
];
const MOUTH = [
  `<path d="M42 81q8-6 16 0" fill="none"/>`,
  `<path d="M42 79h15" fill="none"/>`,
  `<path d="M39 76q11 9 22 0" fill="none"/>`,
  `<path d="M36 74h28q-2 14-14 14t-14-14z" fill="${INK}"/><path d="M42 85q8-6 16 0-8 6-16 0z" fill="#ff4f79" stroke="none"/>`,
  `<path d="M33 72h34q0 20-17 20t-17-20z" fill="${INK}"/><path d="M36.500 73.500h27v4h-27z" fill="#fff" stroke="none"/><path d="M41 87.500q9-7 18 0-9 6-18 0z" fill="#ff4f79" stroke="none"/>`,
];
/** What sits around the face: a rain cloud, a butterfly, sparks. */
const EXTRA = [
  `<path d="M70 17a6 6 0 0 1 3-11 8 8 0 0 1 14 0 6 6 0 0 1 4 11z" fill="#fff"/><path d="M75 22l-2 5M83 22l-2 5M91 22l-2 5" fill="none"/>`,
  "",
  `<path d="M86 22c-3-10-13-9-11-1 1 4 6 5 9 4-6 3-5 10 1 7zM86 22c3-10 13-9 11-1-1 4-6 5-9 4 6 3 5 10-1 7z" fill="#a86be0" stroke-width="2.500"/>`,
  "",
  `<path d="M8 30l9 5M5 47h9M92 30l-9 5M95 47h-9M14 14l7 8M86 14l-7 8" fill="none"/>`,
];
/** An original little Aggy: cap, pink hair, round glasses. `n` = 1 to 5. */
export function face(n: number): string {
  const i = Math.max(1, Math.min(5, n)) - 1, wild = i === 4;
  const hair = wild
    ? `<path d="M24 42L9 50l11 4-13 11 14 1-9 14 15-4-1 13 12-9h24l12 9-1-13 15 4-9-14 14-1-13-11 11-4-15-8z" fill="${HAIR}"/>`
    : `<path d="M22 40c-9 14-4 26-10 40 6 2 9 0 12-3-1 6-3 9-6 13 8 1 13-2 16-6h32c3 4 8 7 16 6-3-4-5-7-6-13 3 3 6 5 12 3-6-14-1-26-10-40z" fill="${HAIR}"/>`;
  return `<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><rect width="100" height="100" fill="${TILE[i]}"/><g stroke="${INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${hair}<path d="M26 46c-3 26 8 46 24 46s27-20 24-46z" fill="#fff"/><path d="M24 50c1-7 4-11 7-13h38c3 2 6 6 7 13-6-2-9-5-11-8-3 4-7 6-12 7l2-6c-7 6-20 9-31 7z" fill="${HAIR}"/><path d="M20 36c-2-14 8-26 30-26s32 12 30 26c-18-7-42-7-60 0z" fill="#3b2a4a"/><path d="M19 37c20-8 42-8 62 0-3 5-7 6-10 6-14-5-28-5-42 0-3 0-7-1-10-6z" fill="${INK}"/><path d="M53 16.500a7 7 0 1 0 3 10 6 6 0 1 1-3-10z" fill="#ffd36b" stroke-width="1.500"/>${lens(36.5, EYES[i](36.5))}${lens(63.5, EYES[i](63.5))}<path d="M48 55q2-2 4 0" fill="none"/>${MOUTH[i]}${EXTRA[i]}</g></svg>`;
}
export const challengeTile = (short: string) => `<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><rect width="100" height="100" fill="#7a2fa8"/><text x="50" y="62" text-anchor="middle" font-family="Literata,Georgia,serif" font-size="34" fill="#fff" textLength="80" lengthAdjust="spacingAndGlyphs">${short}</text></svg>`;

export const SIGNOFF_CSS = `
.signoff{position:relative;margin-top:3.5rem;padding:1.5rem 1.25rem 1.25rem;overflow:visible;border-radius:0 2rem 0 0;background:var(--plate);color:#fff}
.signoff:has(.total){margin-bottom:4rem}
.signoff h2{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.signoff ul{display:flex;flex-wrap:wrap;justify-content:center;gap:1.25rem .75rem}
.signoff li{flex:0 1 calc(33.3% - .75rem);text-align:center;font:750 1.125rem/1.3 var(--head)}
.signoff svg{display:block;width:100%;margin:.5rem 0 .4rem}
@media (min-width:40.01rem){.signoff li{flex:1 1 0;max-width:9.500rem}}
.signoff b{font-size:1.375rem;font-weight:900}.signoff .word{font-size:1.125rem;line-height:1.8rem}
.signoff i{display:block;height:.7rem;margin-top:.4rem;background:linear-gradient(90deg,#ff4f79 calc(var(--n)*10%),#6d5a62 0);-webkit-mask:repeating-linear-gradient(90deg,#000 0 calc(10% - 2px),transparent 0 10%);mask:repeating-linear-gradient(90deg,#000 0 calc(10% - 2px),transparent 0 10%)}
.signoff .total{position:absolute;right:0;top:100%;margin:-1px 0 0;padding:.1em .5em .3em;background:var(--plate);font:800 1.25rem/1.1 var(--head);border-radius:0 0 0 .8em}.signoff .total b{font-size:2em;margin-left:.2em}`;
/** The strip for the review page, or "" when nothing is marked. */
export function signoffHtml(s: Signoff, total?: readonly [string, string]): string {
  const tiles = MARKS.flatMap(([id, label]) => (s[id] ? [`<li>${label}${face(mood(s[id]))}<b aria-label="${s[id]} out of 5">${s[id].toFixed(1)}</b><i style="--n:${s[id] * 2}"></i></li>`] : []));
  const c = CHALLENGES.find(([id]) => id === s.challenge);
  if (c) tiles.push(`<li>Challenge${challengeTile(c[1])}<b class="word">${c[2]}</b></li>`);
  return tiles.length ? `<section id="signoff" class="signoff">\n<h2>Marks</h2>\n<ul>${tiles.join("")}</ul>${total ? `\n<p class="total">Total <b>${total[0]}</b>${total[1] ? `/${total[1]}` : ""}</p>` : ""}\n</section>` : "";
}
/** The same marks as one line of text. */
export function signoffText(s: Signoff): string {
  const c = CHALLENGES.find(([id]) => id === s.challenge);
  return [...MARKS.flatMap(([id, label]) => (s[id] ? [`${label} ${s[id].toFixed(1)}/5`] : [])), ...(c ? [`Challenge: ${c[2]}`] : [])].join(", ");
}

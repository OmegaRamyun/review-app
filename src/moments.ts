// A moment is one thing: a time, a note, the words said there, and a picture or a clip.
// Points hold the moment. A clip belongs to a point. No DOM here (see moments.test.mjs).
import { extractJson, groundPoint, isGameLine, type Seg } from "./exegesis";
import { bucketLabel, bucketsFor, newPoint, type Mode, type Point, type PointsFile } from "./points";
import { fmtStamp } from "./review";

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const ends = (t: string) => /[.!?…]["')\]]*\s*$/.test(t);

/** The run of lines someone was saying at `t`: whole sentences where it can, up to about 25 words. */
export function lineRange(segments: readonly Seg[], t: number, max = 25): { from: number; to: number } | null {
  const dist = (g: Seg) => Math.max(0, g.s - t, t - g.e);
  let at = -1;
  segments.forEach((g, i) => { if (g.t.trim() && dist(g) <= 6 && (at < 0 || dist(g) < dist(segments[at]))) at = i; });
  if (at < 0) return null;
  // Reading the game aloud says little. The reviewer's own words just after it say more.
  if (isGameLine(segments[at])) for (let i = at; i < segments.length && segments[i].s - t <= 8; i++) if (!isGameLine(segments[i]) && segments[i].t.trim()) { at = i; break; }
  let from = at, to = at, n = words(segments[at].t);
  const same = (i: number) => isGameLine(segments[i]) === isGameLine(segments[at]);
  while (from > 0 && same(from - 1) && !ends(segments[from - 1].t) && segments[from].s - segments[from - 1].e < 1.5 && n + words(segments[from - 1].t) <= max) n += words(segments[--from].t);
  while (to + 1 < segments.length && same(to + 1) && !ends(segments[to].t) && segments[to + 1].s - segments[to].e < 1.5 && n + words(segments[to + 1].t) <= max) n += words(segments[++to].t);
  return { from, to };
}
export function quoteAt(segments: readonly Seg[], t: number): string {
  const r = lineRange(segments, t);
  return r ? segments.slice(r.from, r.to + 1).map((g) => g.t.trim()).join(" ") : "";
}

/** A clip that starts and ends between sentences, 8 to 30 seconds long. */
export function clipAround(segments: readonly Seg[], t: number, duration = Infinity): { start: number; end: number } {
  const r = lineRange(segments, t);
  let start = Math.min(t, r ? segments[r.from].s : t - 6) - 1.5, end = Math.max(t, r ? segments[r.to].e : t + 6) + 1;
  // Keep going to the end of what is being said, so the reaction is in the clip.
  for (let i = r ? r.to + 1 : segments.length; i < segments.length && end - start < 12 && segments[i].s - end < 1.5; i++) end = segments[i].e + 0.5;
  if (end - start < 8) end = start + 8;
  if (end - start > 30) { start = Math.max(start, t - 12); end = Math.min(end, start + 30); }
  start = Math.max(0, start); end = Math.min(end, duration);
  return { start: +Math.max(0, Math.min(start, end - Math.min(8, end))).toFixed(2), end: +end.toFixed(2) };
}

export interface MomentClip { id: string; start: number; end: number; title: string; bucket?: string; point?: string }

/**
 * Give each clip its moment: the one it was made for, else the nearest one it shows that has no clip yet.
 * A clip that shows none becomes a moment of its own, with the words said in it. `home` is the section
 * a clip shows in. `wanted` says which clips count, and `make` which of those may add a moment.
 */
export function linkClips<C extends MomentClip>(file: PointsFile, clips: readonly C[], segments: readonly Seg[], home: (c: C) => string | null, wanted: (c: C) => boolean, make: (c: C) => boolean = wanted): Point[] {
  const byId = new Map(file.points.map((p) => [p.id, p])), taken = new Set<string>(), made: Point[] = [];
  const own = clips.filter(wanted);
  for (const c of own) if (c.point && byId.has(c.point) && !taken.has(c.point)) { taken.add(c.point); delete c.bucket; } else delete c.point;
  for (const c of own) {
    if (c.point || c.bucket === "") continue; // "" = the reviewer put it at the end of the page
    const where = c.bucket || home(c), off = (p: Point) => Math.max(0, c.start - p.time, p.time - c.end);
    const near = file.points.filter((p) => !taken.has(p.id) && off(p) <= 4)
      .sort((a, b) => Number(b.bucket === where) - Number(a.bucket === where) || off(a) - off(b) || Math.abs(a.time - c.start) - Math.abs(b.time - c.start));
    // A section picked by hand is kept, even when a moment elsewhere shows the same thing.
    let p = near.find((x) => !c.bucket || x.bucket === where);
    if (!p && make(c)) {
      const closest = [...file.points].sort((a, b) => off(a) - off(b))[0];
      const said = segments.find((g) => g.s >= c.start && g.s <= c.end && !isGameLine(g) && g.t.trim());
      p = newPoint(file, { bucket: where || closest?.bucket || "overview", time: c.start, quote: said ? quoteAt(segments, said.s) : "", text: c.title.trim(), screenshot: null, shot_time: null });
      made.push(p);
    }
    if (p) { c.point = p.id; taken.add(p.id); delete c.bucket; if (!p.text.trim() && c.title.trim()) p.text = c.title.trim(); }
  }
  return made;
}

/** Ask for the note and section of one moment the reviewer marked by hand. */
export function momentPrompt(o: { title: string; mode: Mode; time: number; quote: string; note: string; segments: readonly Seg[] }): string {
  const lines = o.segments.filter((g) => g.e >= o.time - 45 && g.s <= o.time + 45).map((g) => `[${fmtStamp(g.s)}] ${isGameLine(g) ? "(GAME TEXT) " : ""}${g.t}`);
  return [
    "A game reviewer marked one moment in their recording. Sort it into their review.",
    'Reply with ONE JSON object and nothing else: {"bucket": "<section id>", "text": "one-sentence note", "quote": "words copied from the transcript"}',
    `Section ids: ${bucketsFor(o.mode).map((b) => `"${b.id}" (${bucketLabel(b.id).replace(/ \(rapid\)$/, "")})`).join(", ")}.`,
    "The note says what the reviewer thought, in their own first-person voice, using only what they said. The quote is up to 25 words, word for word, of the reviewer's reaction, not the game text they were reading.",
    "If nothing said there is about the game, leave text and quote empty.",
    `Game: ${o.title.trim() || "(untitled)"}`,
    `The marked moment: [${fmtStamp(o.time)}]${o.quote ? ` "${o.quote}"` : ""}`,
    o.note.trim() ? `The reviewer's own note: ${o.note.trim()}` : "",
    "TRANSCRIPT around it:", ...lines,
  ].filter(Boolean).join("\n");
}
export function parseMoment(raw: string, mode: Mode, time: number, segments: readonly Seg[]): { bucket: string; text: string; quote: string } {
  const v = extractJson(raw) as { bucket?: unknown; text?: unknown; quote?: unknown };
  const bucket = bucketsFor(mode).some((b) => b.id === v?.bucket) ? String(v.bucket) : "", want = String(v?.quote ?? "").trim();
  // The words come from the transcript, never from the answer.
  return { bucket, text: String(v?.text ?? "").trim().slice(0, 400), quote: want ? groundPoint(time, want, segments)?.quote ?? "" : "" };
}

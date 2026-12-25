import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve(spec, ctx, next) { try { return next(spec, ctx); } catch (e) { if (spec.startsWith(".") && !/\.[a-z]+$/i.test(spec)) return next(`${spec}.ts`, ctx); throw e; } } });
const M = await import("./moments.ts");
const { emptyPoints, newPoint } = await import("./points.ts");

const segs = [
  { s: 10, e: 12, t: "So I jumped" }, { s: 12.2, e: 14, t: "and it felt great." }, { s: 14.5, e: 16, t: "Look at that!" },
  { s: 40, e: 43, t: "The door creaks open.", game: true }, { s: 43.2, e: 46, t: "Oh, that is so creepy." }, { s: 100, e: 103, t: "Anyway." },
];
const pt = (f, bucket, time, text = "", screenshot = null) => newPoint(f, { bucket, time, text, quote: "", screenshot, shot_time: null });

test("the words at a moment are whole sentences, and the reviewer's rather than the game's", () => {
  assert.equal(M.quoteAt(segs, 11), "So I jumped and it felt great.");
  assert.equal(M.quoteAt(segs, 13), "So I jumped and it felt great.");
  assert.equal(M.quoteAt(segs, 41), "Oh, that is so creepy.");
  assert.equal(M.quoteAt(segs, 70), "");
  assert.equal(M.quoteAt([], 5), "");
});

test("a clip starts and ends between sentences", () => {
  const c = M.clipAround(segs, 13);
  assert.ok(c.start <= 10 && c.end >= 16 && c.end - c.start >= 8 && c.end - c.start <= 30, JSON.stringify(c));
  for (const [t, d] of [[0, 3], [70, 600], [102, 103.5], [0.5, 600]]) {
    const k = M.clipAround(segs, t, d);
    assert.ok(k.start >= 0 && k.end <= d && k.end > k.start && k.start <= t && k.end >= t, `${t} ${JSON.stringify(k)}`);
  }
});

test("a clip joins the moment it shows, and one that shows none becomes a moment", () => {
  const f = emptyPoints(), jump = pt(f, "controls", 11, "Great jump", "a.jpg"), other = pt(f, "good", 12, "Fun"), far = pt(f, "audio", 41);
  const clips = [
    { id: "a", start: 9, end: 17, title: "Jump" }, { id: "b", start: 38, end: 47, title: "Creepy door" },
    { id: "c", start: 99, end: 104, title: "End" }, { id: "d", start: 9, end: 17, title: "x", bucket: "" }, { id: "e", start: 9, end: 17, title: "unused" },
  ];
  const made = M.linkClips(f, clips, segs, (c) => (c.id === "a" ? "controls" : c.id === "c" ? "bad" : null), (c) => c.id !== "e");
  assert.equal(clips[0].point, jump.id); assert.equal(jump.text, "Great jump");
  assert.equal(clips[1].point, far.id); assert.equal(far.text, "Creepy door", "an empty note takes the clip's name");
  assert.deepEqual(made.map((p) => [p.bucket, p.text, p.quote]), [["bad", "End", "Anyway."]]);
  assert.equal(clips[2].point, made[0].id);
  assert.equal(clips[3].point, undefined); assert.equal(clips[4].point, undefined);
  assert.equal(other.text, "Fun");
  // Doing it again changes nothing.
  const before = JSON.stringify([f, clips]);
  assert.equal(M.linkClips(f, clips, segs, () => null, (c) => c.id !== "e").length, 0);
  assert.equal(JSON.stringify([f, clips]), before);
});

test("two clips never share a moment, and a section picked by hand is kept", () => {
  const f = emptyPoints(), p = pt(f, "controls", 11, "Jump");
  const clips = [{ id: "a", start: 9, end: 17, title: "A", point: p.id }, { id: "b", start: 10, end: 18, title: "B", point: p.id }, { id: "c", start: 9, end: 17, title: "C", bucket: "audio" }];
  M.linkClips(f, clips, segs, () => "controls", () => true);
  assert.equal(new Set(clips.map((c) => c.point)).size, 3);
  assert.equal(f.points.find((x) => x.id === clips[2].point).bucket, "audio");
  const g = emptyPoints(); pt(g, "controls", 500);
  assert.equal(M.linkClips(g, [{ id: "z", start: 9, end: 17, title: "Z" }], segs, () => null, () => true, () => false).length, 0, "suggestions may stay without one");
});

test("a new draft keeps the moments the reviewer marked, even with a note Claude wrote", async () => {
  const { applyAiPoints } = await import("./points.ts"), f = emptyPoints();
  Object.assign(pt(f, "audio", 10, "Loud"), { ai: true, mine: true }); Object.assign(pt(f, "audio", 50, "Old"), { ai: true });
  applyAiPoints(f, [{ bucket: "audio", time: 11, quote: "", text: "Same" }, { bucket: "good", time: 90, quote: "", text: "New" }]);
  assert.deepEqual(f.points.map((p) => p.text), ["Loud", "New"]);
});

test("one moment: prompt and answer", () => {
  const p = M.momentPrompt({ title: "Hop", mode: "full", time: 13, quote: "", note: "", segments: segs });
  assert.match(p, /\[0:10\] So I jumped/); assert.match(p, /\(GAME TEXT\) The door/); assert.doesNotMatch(p, /Anyway/);
  assert.deepEqual(M.parseMoment('```json\n{"bucket":"feel","text":" Jumping feels great. ","quote":"it felt great"}\n```', "full", 13, segs), { bucket: "feel", text: "Jumping feels great.", quote: "and it felt great." });
  assert.equal(M.parseMoment('{"bucket":"nope","text":"","quote":""}', "full", 13, segs).bucket, "");
  assert.throws(() => M.parseMoment("sorry", "full", 13, segs), /JSON/);
});

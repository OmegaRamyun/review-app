import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve(spec, ctx, next) { try { return next(spec, ctx); } catch (e) { if (spec.startsWith(".") && !/\.[a-z]+$/i.test(spec)) return next(`${spec}.ts`, ctx); throw e; } } });
const { diffWords, parseRead, readPrompt, textAt, useEdit } = await import("./readover.ts");
const { emptyReview } = await import("./review.ts");
const { emptyPoints, newPoint } = await import("./points.ts");
const { PAGE_BIG, PAGE_TARGET, pickStep, webJob, webSize, WEB_STEPS } = await import("./clip.ts");

const setup = () => {
  const pts = emptyPoints(), add = (bucket, text, quote, screenshot = null) => newPoint(pts, { bucket, time: 100, text, quote, screenshot, shot_time: null });
  const a = add("audio", "Inspector Knox was funny.", "We got the inspector knocks", "a.jpg"), b = add("good", "Title screen", "", "b.jpg");
  const review = emptyReview();
  review.verdict = "Its funny"; review.score = "7";
  review.sections.controls = { prose: "The hook read as broken [12:34]. I loved it, I loved it.\n\nIt’s “fine”.", draft: false };
  const segments = [{ s: 95, e: 99, t: "Before." }, { s: 100, e: 110, t: "This bit is great." }, { s: 200, e: 210, t: "Not in it." }];
  return { a, b, o: { title: "T", mode: "full", review, points: pts.points, clips: [{ id: "c1", point: a.id, start: 90, end: 140 }], segments, buckets: ["controls", "audio", "good"], canTrim: true } };
};
const parse = (o, v) => parseRead("```json\n" + JSON.stringify(v) + "\n```", o);

test("the question holds the whole page and the transcript", () => {
  const { a, o } = setup(), p = readPrompt(o);
  for (const x of ["<verdict>Its funny</verdict>", "<section:controls>The hook", `<note:${a.id}>Inspector`, `<quote:${a.id}>We got`, "Score: 7", "This bit is great.", "Not in it.", "audio bug", '"trim"', "Picture at the top of the page: none"]) assert.ok(p.includes(x), x);
  assert.ok(!readPrompt({ ...o, segments: [] }).includes("TRANSCRIPT")); assert.ok(readPrompt(o, 6000).length <= 6000);
  assert.ok(!readPrompt({ ...o, canTrim: false }).includes('"do": "trim"'));
});

test("only suggestions that fit the page get through", () => {
  const { a, b, o } = setup(), q = `quote:${a.id}`;
  const r = parse(o, { say: "Good page.", edits: [
    { where: "verdict", find: "Its", to: "It's", why: "Typo" },
    { where: "section:controls", find: "I loved it, I loved it.", to: "I loved it.", why: "Said twice" },
    { where: "section:controls", find: "It's \"fine\".", to: "It’s good.", why: "Quote marks came back straight" },
    { where: q, find: "knocks", to: "Knox", why: "Misheard" },
    { where: q, find: "We got the inspector knocks", to: "The inspector gag was the best joke in the demo", why: "Rewrites what they said" },
    { where: "section:controls", find: "broken [12:34].", to: "broken.", why: "Loses a link" },
    { where: "section:controls", find: "I loved it, I", to: "Loved it, I", why: "Shares words with another" },
    { where: "score", find: "7", to: "9", why: "Never" },
    { where: "section:audio", find: "nothing", to: "x" }, { where: "verdict", find: "not there", to: "x" }, { where: "verdict", find: "funny", to: "funny" },
  ], page: [
    { do: "cover", moment: b.id, why: "It's the title screen" }, { do: "drop", moment: b.id }, { do: "move", moment: a.id, to: "nowhere" }, { do: "drop", moment: "zzz" },
    { do: "trim", clip: "c1", start: "1:35", end: "1:50", why: "Best part" }, { do: "delete everything" },
  ], tips: [{ why: "How long is the demo?" }, {}, "x"] });
  assert.deepEqual(r.list.map((s) => s.kind + (s.find ? `:${s.find}` : "")), ["text:Its", "text:I loved it, I loved it.", "text:It’s “fine”.", "text:knocks", "cover", "trim", "tip"]);
  assert.deepEqual([r.list[5].start, r.list[5].end, r.say, r.dropped], [95, 110, "Good page.", 11]);
  assert.deepEqual(parse(o, { edits: [] }).list, []);
  assert.throws(() => parse(o, { sections: {} })); assert.throws(() => parseRead("Looks great!", o));
  assert.equal(parse({ ...o, canTrim: false }, { page: [{ do: "trim", clip: "c1", start: "1:35", end: "1:50" }] }).list.length, 0);
  assert.equal(parse({ ...o, review: { ...o.review, cover: "x.jpg" } }, { page: [{ do: "cover", moment: b.id }] }).list.length, 0);
});

test("a misheard bug is put right and offered as a moment", () => {
  const { o } = setup();
  const r = parse({ ...o, segments: [...o.segments, { s: 2239, e: 2241, t: "There's a audiobook there." }] }, {
    misheard: [{ heard: "audiobook", meant: "audio bug", why: "Sounds the same" }, { heard: "audiobook", meant: "x" }, { heard: "never said", meant: "x" }],
    missed: [{ t: "37:19", section: "audio", quote: "There's a audiobook there", note: "There's an audio bug here.", why: "It was lost" }, { t: "1:40", section: "audio", quote: "This bit is great.", note: "Already a moment" }, { t: "37:19", section: "nope", note: "x" }] });
  assert.deepEqual(r.list, [{ kind: "fix", heard: "audiobook", meant: "audio bug", why: "Sounds the same" }, { kind: "add", bucket: "audio", time: 2239, quote: "There's a audiobook there.", text: "There's an audio bug here.", why: "It was lost" }]);
});

test("using a suggestion", () => {
  const { a, o } = setup();
  assert.equal(textAt(`note:${a.id}`, o.review, o.points), "Inspector Knox was funny."); assert.equal(textAt("section:nope", o.review, o.points), null);
  assert.equal(useEdit("Its funny", "Its", "It's"), "It's funny"); assert.equal(useEdit("changed", "Its", "x"), null);
  assert.equal(useEdit("One. Two. Three.", "Two.", ""), "One. Three."); assert.equal(useEdit("It was good, really.", ", really", ""), "It was good."); assert.equal(useEdit("A\n\nGone.\n\nB", "Gone.", "").includes("Gone"), false);
  const d = (x, y) => diffWords(x, y).map((k) => ({ same: "", del: "-", add: "+" })[k.op] + k.text);
  assert.deepEqual(d("Its really funny", "It's really funny"), ["-Its", "+It's", " really funny"]);
  assert.deepEqual(d("all of these", "something else"), ["-all of these", "+something else"]);
  for (const [x, y] of [["a b c d e f", "a X Y d e f g"], ["", "new"], ["old", ""], ["I kept clicking and clicking it", "I kept clicking it"]]) {
    const k = diffWords(x, y); assert.equal(k.filter((v) => v.op !== "add").map((v) => v.text).join(""), x); assert.equal(k.filter((v) => v.op !== "del").map((v) => v.text).join(""), y);
  }
});

test("clips are made to fit the page", () => {
  assert.equal(pickStep(15, 1e6), 0); // one short clip can look its best
  for (const [t, pics] of [[15, 1e6], [90, 3e6], [202, 4e6]]) assert.ok(pics + webSize(t, pickStep(t, pics)) <= PAGE_BIG, `${t} seconds`);
  assert.equal(pickStep(3000, 4e6), WEB_STEPS.length - 1); // never worse than the last step
  // One more picture must not make every clip again. A lot more clips does.
  const edge = (PAGE_TARGET - 2e6) / webSize(1, 1); assert.equal(pickStep(edge, 2e6, 1), 1); assert.equal(pickStep(edge, 2.2e6, 1), 1); assert.equal(pickStep(edge, 2.2e6), 2); assert.equal(pickStep(edge * 2, 2e6, 1), 2);
  assert.ok(WEB_STEPS.every((s) => s.side <= 960));
  const j = webJob(15, 1080, 606, "avc", 2); assert.deepEqual([j.width, j.height, j.ext, j.audioKbps], [960, 538, "mp4", 96]); assert.ok(j.cap < 1.4 * webSize(15, 2));
  assert.deepEqual([webJob(5, 480, 270, "vp9", 0).width, webJob(5, 480, 270, "vp9", 0).ext], [480, "webm"]);
});

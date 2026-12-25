// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// review.ts imports "./points" extensionless (bundler style); let node resolve it to the .ts file.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".") && !/\.[a-z]+$/i.test(spec)) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const R = await import("./review.ts");
const { emptyPoints, newPoint } = await import("./points.ts");

function fixture() {
  const pts = emptyPoints();
  newPoint(pts, { bucket: "controls", quote: "the jump feels floaty", time: 75, text: "Jump is floaty", screenshot: "shot-p0001-1.jpg", shot_time: 76 });
  newPoint(pts, { bucket: "overview", quote: "okay so this is", time: 3, text: "Hook: <grapple> & dash", screenshot: null, shot_time: null });
  newPoint(pts, { bucket: "rapid-feel", quote: "", time: 40, text: "Feels snappy", screenshot: null, shot_time: null });
  newPoint(pts, { bucket: "controls", quote: "", time: 20, text: "Rebindable", screenshot: null, shot_time: null });
  return pts.points;
}

test("sections: buckets with points, mode order first, other-mode buckets after", () => {
  const pts = fixture();
  assert.deepEqual(R.sectionBuckets("full", pts), ["overview", "controls", "rapid-feel"]);
  assert.deepEqual(R.sectionBuckets("rapid", pts), ["rapid-feel", "overview", "controls"]);
  assert.deepEqual(R.pointsIn(pts, "controls").map((p) => p.time), [20, 75]);
});

test("review.json round-trip + damage tolerance", () => {
  const r = R.emptyReview();
  r.verdict = "Worth a wishlist";
  r.sections.controls = { prose: "x", draft: true };
  assert.deepEqual(R.parseReview(JSON.stringify(r)), r);
  assert.deepEqual(R.parseReview(null), R.emptyReview());
  const bad = R.parseReview('{"verdict":5,"sections":{"a":null,"b":{"prose":"p"}},"publish_state":"nope"}');
  assert.equal(bad.verdict, "");
  assert.deepEqual(bad.sections, { b: { prose: "p", draft: false } });
  assert.equal(bad.publish_state, "draft");
});

test("draft prompt carries notes per bucket and never asks for a score", () => {
  const pts = fixture();
  const p = R.draftPrompt({ title: "Hookshot", mode: "rapid", verdict: "Promising", who_for: "platformer fans", points: pts }, ["overview", "controls"]);
  assert.match(p, /Game: Hookshot/);
  assert.match(p, /## controls — Controls\n- \[0:20\] Rebindable\n- \[1:15\] Jump is floaty \(said while playing: "the jump feels floaty"\)/);
  assert.doesNotMatch(p, /rapid-feel/);
  assert.match(p, /demo-day/);
  assert.match(R.DRAFT_SYSTEM, /Do not give scores/);
});

test("parseDraft: fences, unknown buckets dropped, garbage rejected", () => {
  const out = R.parseDraft('```json\n{"sections":{"controls":" Floaty. ","evil":"x","overview":""}}\n```', ["controls", "overview"]);
  assert.deepEqual(out, { controls: "Floaty." });
  assert.throws(() => R.parseDraft("sure! here you go", ["controls"]), /not JSON/);
  assert.throws(() => R.parseDraft('{"text":"hi"}', ["controls"]), /sections/);
});

test("applyDraft never overwrites the user's own prose", () => {
  const r = R.emptyReview();
  r.sections.controls = { prose: "Mine.", draft: false };
  r.sections.overview = { prose: "Old draft", draft: true };
  const res = R.applyDraft(r, { controls: "AI", overview: "New draft", camera: "AI cam" });
  assert.deepEqual(res, { filled: ["overview", "camera"], kept: ["controls"] });
  assert.deepEqual(r.sections.controls, { prose: "Mine.", draft: false });
  assert.deepEqual(r.sections.camera, { prose: "AI cam", draft: true });
  assert.deepEqual(R.unreviewedDrafts(r, ["controls", "overview"]), ["overview"]);
});

test("page: escaped, plain headings, unchecked text marked, no score in rapid mode", () => {
  const pts = fixture();
  const review = R.emptyReview();
  review.score = "7/10";
  review.verdict = "Play it";
  review.sections.controls = { prose: "Para one.\n\nPara <two>.", draft: true };
  const input = { title: "Hookshot", mode: "full", review, points: pts, shotUrl: (n) => `shots/${n}`, date: "2026-11-08T20:00:00Z" };
  const full = R.renderPage(input);
  assert.match(full, /<h1>Hookshot<\/h1>\n<p class="lede">Play it<\/p>/);
  assert.match(full, /<section id="overview" aria-label="Overview">/);
  assert.match(full, /<h2>Controls<\/h2>/);
  assert.match(full, /Hook: &lt;grapple&gt; &amp; dash/);
  assert.doesNotMatch(full, /<grapple>/);
  assert.match(full, /<div class="text unchecked"><h2>Controls<\/h2>\n<p>Para one\.<\/p>\n<p>Para &lt;two&gt;\.<\/p><\/div>/);
  assert.match(full, /src="shots\/shot-p0001-1\.jpg"/);
  assert.match(full, /<p class="score" aria-label="Score: 7\/10">7<small>\/10<\/small>/);
  assert.match(full, /8 November 2026/);
  assert.doesNotMatch(full, /FIELD NOTES|<pre/i);
  const rapid = R.renderPage({ ...input, mode: "rapid" });
  assert.doesNotMatch(rapid, /7\/10|Score/);
  assert.match(rapid, /Quick take/);
});

test("moments fold away under written text and show when there is none", () => {
  const pts = emptyPoints();
  for (const bucket of ["controls", "camera"]) newPoint(pts, { bucket, quote: "", time: 20, text: "Rebindable", screenshot: null, shot_time: null });
  const review = R.emptyReview();
  review.sections.controls = { prose: "Tight.", draft: false };
  review.sections.good = { prose: "Fun.", draft: false };
  const html = R.renderPage({ title: "Test", mode: "full", review, points: pts.points, shotUrl: () => null, date: "2026-12-01" });
  const sec = (id) => html.match(new RegExp(`<section id="${id}">[\\s\\S]*?</section>`))[0];
  assert.match(sec("controls"), /<details><summary>1 moment from the recording<\/summary>/);
  assert.match(sec("camera"), /Rebindable/); assert.doesNotMatch(sec("camera"), /<details/);
  assert.doesNotMatch(sec("good"), /moment/);
});

test("a moment sits under its own screenshot, else under the clip that shows it", () => {
  const pts = emptyPoints();
  const add = (time, text, quote, screenshot = null) => newPoint(pts, { bucket: "controls", quote, time, text, screenshot, shot_time: null });
  add(20, "Floaty jump", "it <floats>", "a.jpg"); add(50, "Late dash", "too late"); add(52, "Coyote time", "nice"); add(300, "Rebinding", "good menu"); add(400, "", "wow", "b.jpg");
  const review = R.emptyReview();
  review.sections.controls = { prose: "Mostly good.", draft: false };
  const clip = { start: 48, end: 55, title: "Late dash", bucket: "controls", src: "c.mp4", poster: null, width: 1280, height: 720 };
  const html = R.renderPage({ title: "T", mode: "full", review, points: pts.points, shotUrl: (n) => n, clips: [clip], date: "", fromGame: (p) => p.quote === "nice" });
  assert.match(html, /src="a\.jpg"[^>]*><figcaption>Floaty jump<q>it &lt;floats&gt;<\/q><\/figcaption>/);
  assert.match(html, /<\/video><figcaption>Late dash<q>too late<\/q><span>Coyote time<q>nice<\/q> \(from the game\)<\/span><\/figcaption>/);
  assert.match(html, /src="b\.jpg"[^>]*><figcaption><q>wow<\/q><\/figcaption>/);
  assert.match(html, /<summary>1 moment from the recording<\/summary>[\s\S]*<li>Rebinding <q>good menu<\/q><\/li>/);
  assert.equal(html.match(/<q>/g).length, 5, "nothing is said twice");
});

test("saved clips play in the section that talks about them", () => {
  const pts = emptyPoints();
  newPoint(pts, { bucket: "controls", quote: "", time: 100, text: "Jump", screenshot: null, shot_time: null });
  const review = R.emptyReview();
  review.sections.overview = { prose: "A platformer [1:40]. More [50:00, 51:00].", draft: false };
  review.sections.controls = { prose: "Good jump [1:41].", draft: false };
  review.sections.bad = { prose: "It ends [10:05].", draft: false };
  const clip = (start, end, title) => ({ start, end, title, src: `clips/${start}.mp4`, poster: null, width: 1280, height: 720 });
  const clips = [clip(600, 610, "The <end>"), clip(95, 105, "Jump"), clip(2000, 2010, "")];
  assert.deepEqual(R.placeClips(clips, ["overview", "controls", "bad"], pts.points, review), ["bad", "controls", null]);
  // The reviewer's own choice wins, also for a section that holds nothing else.
  assert.deepEqual(R.placeClips([{ ...clips[0], bucket: "overview" }, { ...clips[1], bucket: "" }], ["overview", "controls"], pts.points, review), ["overview", null]);
  assert.match(R.renderPage({ title: "T", mode: "full", review, points: [], shotUrl: () => null, clips: [{ ...clips[0], bucket: "audio" }], date: "" }), /<section id="audio">\n<div class="solo"><div class="text"><h2>Sound<\/h2>\n<\/div><figure class="lead"/);
  const html = R.renderPage({ title: "T", mode: "full", review, points: pts.points, shotUrl: () => null, clips, date: "" });
  const sec = (id) => html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))[0];
  assert.match(sec("controls"), /<figure class="lead" id="clip-1"><video controls [^>]*src="clips\/95\.mp4"/);
  assert.match(sec("bad"), /src="clips\/600\.mp4"[\s\S]*<figcaption>The &lt;end&gt;<\/figcaption>/);
  assert.match(sec("clips"), /<h2>More clips<\/h2>[\s\S]*src="clips\/2000\.mp4"/);
  // Times go: readers have no recording. One that a clip elsewhere shows becomes a link.
  assert.match(sec("overview"), /A platformer \(<a href="#clip-1">watch the clip<\/a>\)\. More\./);
  assert.match(sec("controls"), /<p>Good jump\.<\/p>/);
  assert.equal(html.match(/<video/g).length, 3);
  assert.equal(R.fmtStamp(3725), "1:02:05");
  assert.equal(R.fmtStamp(75), "1:15");
});

test("AI points keep a section unchecked until it is signed off", () => {
  const rv = R.emptyReview(); rv.sections.camera = { prose: "mine", draft: false };
  const p = { id: "p1", bucket: "camera", quote: "", time: 1, text: "x", screenshot: null, shot_time: null, order: 1, ai: true };
  assert.deepEqual(R.unreviewedDrafts(rv, ["camera"], [p]), ["camera"]);
  assert.deepEqual(R.unreviewedDrafts(rv, ["camera"], [{ ...p, ai: undefined }]), []);
});

test("filling again keeps text the reviewer edited, even before it is checked", () => {
  const rv = R.emptyReview(); rv.sections.good = { prose: "my edit", draft: true, edited: true }; rv.sections.bad = { prose: "ai", draft: true };
  assert.deepEqual(R.applyDraft(rv, { good: "new", bad: "new" }), { filled: ["bad"], kept: ["good"] });
  rv.ai_head = true;
  const back = R.parseReview(JSON.stringify(rv));
  assert.equal(back.sections.good.edited, true); assert.equal(back.ai_head, true); assert.ok(!("ai_head" in R.parseReview(JSON.stringify(R.emptyReview()))));
});

test("lists, scores, and one figure per moment", () => {
  assert.deepEqual(R.textBlocks("Do this:\n- One\n- Two\n\n- Three\n\n1. First\n2) Second\n\nA line\nand another\n\n-5 is a number"), [
    { p: "Do this:" }, { tag: "ul", items: ["One", "Two", "Three"] }, { tag: "ol", items: ["First", "Second"] }, { p: "A line\nand another" }, { p: "-5 is a number" }]);
  const pts = emptyPoints(), add = (time, text, quote, screenshot) => newPoint(pts, { bucket: "good", time, text, quote, screenshot, shot_time: null });
  const hook = add(100, "The hook", "I love this hook", "hook.jpg"); add(200, "The desk", "Nice desk", "desk.jpg"); add(300, "Only words", "Said it", null);
  const review = R.emptyReview(); review.sections.good = { prose: "Fun.\n- <b>Hook</b>", draft: false };
  const page = (score) => { review.score = score; return R.renderPage({ title: "T", mode: "full", review, points: pts.points, shotUrl: (n) => n, date: "", clips: [{ start: 500, end: 510, title: "Clip name", src: "c.mp4", poster: null, width: 16, height: 9, point: hook.id, bucket: "good" }] }); };
  const html = page("7");
  assert.match(html, /7<small>\/10<\/small>/); assert.match(html, /<ul><li>&lt;b&gt;Hook/);
  assert.doesNotMatch(html, /hook\.jpg/, "the clip takes the picture's place");
  assert.match(html, /<\/video><figcaption>The hook<q>I love this hook<\/q><\/figcaption>/, "a clip has the same words a picture has");
  assert.match(html, /<div class="gallery"><figure><img src="desk\.jpg"[^>]*><figcaption>The desk<q>Nice desk<\/q>/);
  assert.match(html, /<summary>1 moment from/);
  assert.match(page("85"), /score" aria-label="Score: 85">85<\/p>/); assert.match(page("4/5"), /4<small>\/5</); assert.match(page("Worth it on sale"), /score words">Worth it on sale</);
  assert.doesNotMatch(page(""), /class="score/);
});

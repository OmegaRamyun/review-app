// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
  resolve(spec, ctx, next) {
    try { return next(spec, ctx); } catch (e) {
      if (spec.startsWith(".") && !/\.[a-z]+$/i.test(spec)) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const X = await import("./exegesis.ts");
const { emptyPoints, newPoint } = await import("./points.ts");

const pts = () => {
  const f = emptyPoints();
  newPoint(f, { bucket: "camera", quote: "camera clips into walls", time: 75, text: "Camera clips in tight corridors", screenshot: null, shot_time: null });
  newPoint(f, { bucket: "audio", quote: "", time: 130, text: "Music loops too fast", screenshot: null, shot_time: null });
  return f.points;
};
const input = (over = {}) => ({ title: "Spoopy Game", mode: "full", style: "dev", length: "standard", notes: "", who_for: "", segments: [{ s: 0, e: 4, t: "okay let's go" }, { s: 75, e: 80, t: "camera clips into walls" }], markers: [{ t: 90, note: "boss" }], points: pts(), ...over });

test("full mode asks for the 3Cs + Good/Bad/Ugly frame plus point buckets, verdict last", () => {
  const b = X.exegesisBuckets("full", pts());
  assert.deepEqual(b, ["overview", "character", "camera", "controls", "good", "bad", "ugly", "feedback", "questions", "audio", "verdict"]);
  assert.deepEqual(X.exegesisBuckets("rapid", []), ["rapid-overview", "rapid-feel", "rapid-systems", "rapid-graphics", "rapid-audio", "rapid-verdict"]);
});

test("prompt carries transcript, markers, points and the no-invention / no-score rules", () => {
  const { prompt, buckets, warn } = X.exegesisPrompt(input());
  assert.equal(warn, "");
  assert.ok(buckets.includes("audio"));
  assert.match(prompt, /\[1:15\] camera clips into walls/);
  assert.match(prompt, /\[1:30\] MARKER: boss/);
  assert.match(prompt, /\[1:15\] \(camera\) Camera clips in tight corridors — said: "camera clips into walls"/);
  assert.match(prompt, /never invent/i);
  assert.match(prompt, /Do not give a score/);
  assert.match(prompt, /"ugly": The Ugly/);
});

test("prompt shrinks to fit: merges lines, then cuts with a warning", () => {
  const segments = Array.from({ length: 4000 }, (_, i) => ({ s: i * 3, e: i * 3 + 2, t: "blah ".repeat(10) }));
  const merged = X.exegesisPrompt(input({ segments }), 150000);
  assert.ok(merged.prompt.length <= 150000);
  const cut = X.exegesisPrompt(input({ segments }), 20000);
  assert.ok(cut.prompt.length <= 20000);
  assert.match(cut.warn, /cut/);
});

test("parseExegesis tolerates fences and chatter, keeps only asked sections, cleans clips/chapters", () => {
  const raw = 'Sure! Here you go:\n```json\n' + JSON.stringify({
    sections: { camera: "Clips into walls [1:15].", controls: ["- tight", "- responsive"], bogus: "x", good: "", bad: [] },
    chapters: [{ t: "1:30", title: "Boss" }, { t: "0:00", title: "Start" }, { t: "nope", title: "bad" }],
    clips: [{ start: "1:10", end: "3:00", title: "Camera", why: "shows the bug" }, { start: "2:00", end: "1:00", title: "backwards" }],
  }) + "\n```\nHope that helps";
  const r = X.parseExegesis(raw, ["camera", "controls", "good", "bad"], 600);
  assert.deepEqual(Object.keys(r.sections), ["camera", "controls"]);
  assert.equal(r.sections.controls, "- tight\n- responsive");
  assert.deepEqual(r.chapters.map((c) => c.t), [0, 90]);
  assert.deepEqual(r.clips, [{ start: 70, end: 130, title: "Camera", why: "shows the bug" }]);
  assert.throws(() => X.parseExegesis("no json here", ["camera"]), /not the JSON/);
});

test("reviewMarkdown: prose, field notes, screenshots, empty sections skipped", () => {
  const md = X.reviewMarkdown("Game", "Good", "fans", "7/10", [
    { label: "Camera", prose: "Fine.", notes: [{ time: 75, text: "Clips in corridors", quote: "ugh the camera", shot: "shot-p0001-1.jpg" }, { time: 80, text: " ", quote: "", shot: null }] },
    { label: "Empty", prose: " " },
    { label: "Audio", prose: "", notes: [{ time: 5, text: "Loud", quote: "", shot: null }] },
  ], { kicker: "Full review · 2026-12-01", shotPath: (n) => `shots/${n}` });
  assert.equal(md, [
    "# Game — review", "", "*Full review · 2026-12-01*", "",
    "**Verdict:** Good  \n**Who it's for:** fans  \n**Score:** 7/10", "",
    "## Camera", "", "Fine.", "", "Field notes:", "",
    "- `[1:15]` Clips in corridors — *\"ugh the camera\"*",
    "  ![Camera at 1:15](shots/shot-p0001-1.jpg)", "",
    "## Audio", "", "Field notes:", "", "- `[0:05]` Loud", "",
  ].join("\n"));
  assert.equal(X.reviewMarkdown("", "", "", "", []), "# Untitled — review\n");
});

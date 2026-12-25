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

const said = [
  { s: 10, e: 12, t: "Welcome to the stream." },
  { s: 60, e: 62, t: "This McGay is great." },
  { s: 63, e: 65, t: "The camera keeps hitting the wall," },
  { s: 65, e: 67, t: "and I can't see a thing." },
  { s: 120, e: 122, t: "mcgay. I love McGay's music." },
];
test("AI points land in buckets, with the time and quote taken from the transcript", () => {
  const raw = JSON.stringify({ sections: { camera: "It clips.", audio: "Good music." }, points: [
    { t: "1:10", bucket: "camera", quote: "the camera keeps hitting the wall and I can't see a thing", text: "Camera clips into walls" },
    { t: "2:00", bucket: "audio", quote: "something never said", text: "Likes the music" },
    { t: "1:00", bucket: "nonsense", quote: "", text: "Unknown bucket" },
    { t: "9:00", bucket: "camera", quote: "", text: "Nobody spoke here" },
  ] });
  const r = X.parseExegesis(raw, ["camera"], 600, said, ["camera", "audio"]);
  assert.deepEqual(r.sections, { camera: "It clips.", audio: "Good music." });
  assert.deepEqual(r.points, [
    { bucket: "camera", text: "Camera clips into walls", time: 63, quote: "The camera keeps hitting the wall, and I can't see a thing." },
    { bucket: "audio", text: "Likes the music", time: 120, quote: "mcgay. I love McGay's music." },
  ]);
});
test("misheard words: only ones that are in the transcript, whole words, sentence capitals kept", () => {
  const fixes = [{ heard: "McGay", meant: "make game" }, { heard: "mcgay", meant: "again" }, { heard: "not there", meant: "x" }, { heard: "eat", meant: "ate" }, { heard: "stream", meant: "" }];
  const r = X.parseExegesis(JSON.stringify({ sections: { camera: "x" }, fixes }), ["camera"], 600, said);
  assert.deepEqual(r.fixes, [fixes[0]]);
  assert.deepEqual(X.fixLines(said, fixes[0]), [1, 4]);
  assert.equal(X.fixText(said[1].t, fixes[0]), "This make game is great.");
  assert.equal(X.fixText("McGay. I love McGay's music.", fixes[0]), "Make game. I love make game's music.");
  assert.equal(X.fixText("a (b", { heard: "(b", meant: "$1" }), "a $1");
});
test("the prompt asks for points and fixes, and leaves out the AI's own earlier points", () => {
  const p = [...pts(), { id: "p9", bucket: "feel", quote: "", time: 5, text: "made by the AI", screenshot: null, shot_time: null, order: 9, ai: true }];
  const { prompt, buckets } = X.exegesisPrompt(input({ points: p }));
  assert.match(prompt, /"points": \[/); assert.match(prompt, /"fixes": \[/);
  assert.ok(!prompt.includes("made by the AI")); assert.ok(!buckets.includes("feel"));
});

test("title, verdict line and who it's for are read, and may be missing", () => {
  const ok = X.parseExegesis(JSON.stringify({ title: " Spoopy ", verdict_line: "Good\nfun", who_for: 5, sections: { camera: "x" } }), ["camera"]);
  assert.deepEqual(ok.head, { title: "Spoopy", verdict: "Good fun", who_for: "" });
});

test("game text read aloud: ranges become lines, and the reviewer's ruling wins", () => {
  const segs = [{ s: 10.2, e: 12, t: "I left the village." }, { s: 12.9, e: 14, t: "I never went back." }, { s: 15, e: 16, t: "Ha, that's sad." }, { s: 20, e: 21, t: "Press the lever." }];
  const { game } = X.parseExegesis(JSON.stringify({ sections: { good: "x" }, game_text: ["0:10-0:12", "0:20", "nonsense", null, "0:30-0:05"] }), ["good"], 60, segs);
  assert.deepEqual(game, [0, 1, 3]);
  assert.equal(X.parseExegesis(JSON.stringify({ sections: { good: "x" } }), ["good"], 60, segs).game, null);
  for (const i of game) segs[i].game = true;
  assert.equal(X.quoteIsGame({ time: 10.2, quote: "I left the village. I never went back." }, segs), true);
  assert.equal(X.quoteIsGame({ time: 12.9, quote: "I never went back. Ha, that's sad." }, segs), false);
  assert.equal(X.quoteIsGame({ time: 15, quote: "Ha, that's sad." }, segs), false);
  segs[0].mark = "me"; segs[2].mark = "game";
  assert.equal(X.isGameLine(segs[0]), false);
  assert.equal(X.quoteIsGame({ time: 10.2, quote: "I left the village. I never went back." }, segs), false);
  const lines = X.transcriptLines(segs, [], 60);
  assert.equal(lines, "[0:10] (REVIEWER) I left the village.\n[0:12] I never went back.\n[0:15] (GAME TEXT) Ha, that's sad.\n[0:20] Press the lever.");
});
test("the request explains reading aloud, and the shared text labels a game quote", () => {
  const { prompt } = X.exegesisPrompt({ title: "", mode: "full", style: "dev", length: "short", notes: "", who_for: "", segments: [], markers: [], points: [] });
  assert.match(prompt, /reads the game's dialogue/); assert.match(prompt, /"game_text"/);
  const md = X.reviewMarkdown("G", "", "", "", [{ label: "Story", prose: "", notes: [{ time: 1, text: "Funny", quote: "Boo.", shot: null, game: true }] }]);
  assert.match(md, /Funny — from the game: \*"Boo\."\*/);
});

test("misheard words: guesses are marked, corrections are learned", () => {
  const segs = [{ s: 1, e: 2, t: "There's a audiobook there." }, { s: 3, e: 4, t: "Okay." }];
  const r = X.parseExegesis(JSON.stringify({ sections: { camera: "x" }, fixes: [{ heard: "audiobook", meant: "audio bug", sure: false }, { heard: "Okay", meant: "OK", sure: true }] }), ["camera"], 60, segs);
  assert.deepEqual(r.fixes, [{ heard: "audiobook", meant: "audio bug", unsure: true }, { heard: "Okay", meant: "OK" }]);
  assert.deepEqual(X.handFix("There's a audiobook there.", "There's a audio bug there."), { heard: "audiobook", meant: "audio bug" });
  assert.deepEqual(X.handFix("I love McGay, honestly.", "I love make game, honestly."), null); // too different to be sure it was misheard
  assert.deepEqual(X.handFix("It's Marra again!", "It's Mara again!"), { heard: "Marra", meant: "Mara" });
  for (const [a, b] of [["Same words.", "Same words!"], ["The art is great", "The music was honestly not for me"], ["the dog", "the Dog"], ["One line", "One line and more"]]) assert.equal(X.handFix(a, b), null, a);
  const known = X.remember(X.remember([], { heard: "audiobook", meant: "x" }), { heard: "Audiobook", meant: "audio bug", unsure: true });
  assert.deepEqual(known, [{ heard: "Audiobook", meant: "audio bug" }]); assert.deepEqual(X.knownFixes(known, segs), known); assert.deepEqual(X.knownFixes(known, [segs[1]]), []);
  assert.deepEqual(X.parseKnown(X.knownLines(known) + "\n\nnonsense\na -> b"), [...known, { heard: "a", meant: "b" }]);
  const w = X.listenFor('Just "Like" $(rm) Game', known); assert.equal(w[0], "Just Like rm Game"); assert.equal(w.filter((x) => x === "audio bug").length, 1);
  const p = X.exegesisPrompt({ title: "", mode: "full", style: "dev", length: "short", notes: "", who_for: "", segments: segs, markers: [], points: [], known }).prompt;
  assert.match(p, /"Audiobook" was "audio bug"/); assert.match(p, /"sure" to false/);
});

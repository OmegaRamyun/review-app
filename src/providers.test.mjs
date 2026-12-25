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
const P = await import("./providers.ts");

test("openai verbose_json → offset segments; text-only fallback", () => {
  assert.deepEqual(P.parseOpenAI({ segments: [{ start: 1, end: 2, text: " hi " }, { start: 2, end: 3, text: "" }] }, 600, 60), [{ s: 601, e: 602, t: "hi" }]);
  assert.deepEqual(P.parseOpenAI({ text: "all" }, 10, 5), [{ s: 10, e: 15, t: "all" }]);
});
test("deepgram utterances with offset", () => {
  const j = { results: { utterances: [{ start: 0.5, end: 1.5, transcript: "yo" }] } };
  assert.deepEqual(P.parseDeepgram(j, 100, 10), [{ s: 100.5, e: 101.5, t: "yo" }]);
  assert.deepEqual(P.parseDeepgram({ results: { channels: [{ alternatives: [{ transcript: "flat" }] }] } }, 0, 9), [{ s: 0, e: 9, t: "flat" }]);
});
test("deepgram result file: words become timed lines", () => {
  const w = (punctuated_word, start, end) => ({ word: punctuated_word.toLowerCase(), punctuated_word, start, end });
  const words = [w("Hello", 684, 684.4), w("there.", 684.5, 685), w("Next", 685.1, 685.4), w("bit", 690, 690.3)];
  const j = { metadata: { duration: 700 }, results: { channels: [{ alternatives: [{ transcript: "Hello there. Next bit", words }] }] } };
  const want = [{ s: 684, e: 685, t: "Hello there." }, { s: 685.1, e: 685.4, t: "Next" }, { s: 690, e: 690.3, t: "bit" }];
  assert.deepEqual(P.parseTranscriptFile(JSON.stringify(j), "result.json", 0), want);
  assert.deepEqual(P.parseTranscriptFile("\uFEFF" + JSON.stringify(j, null, 2), "pasted.txt", 0), want);
  assert.deepEqual(P.parseSubs(P.toSRT(want)), want);
  assert.throws(() => P.parseTranscriptFile('{"a":1}', "x.json", 0), /isn't a Deepgram result/);
  assert.throws(() => P.parseTranscriptFile('{"results":', "x.json", 0), /incomplete/);
  assert.equal(P.parseTranscriptFile("{laughs} hi\nyo", "t.txt", 10).length, 2);
});
test("assemblyai sentences are milliseconds", () => {
  assert.deepEqual(P.parseAssembly({ sentences: [{ start: 1500, end: 2500, text: "Hi." }] }, 60), [{ s: 61.5, e: 62.5, t: "Hi." }]);
});
test("elevenlabs words group on sentence ends and pauses", () => {
  const words = [
    { text: "Hello", start: 0, end: 0.4, type: "word" }, { text: " ", start: 0.4, end: 0.5, type: "spacing" }, { text: "there.", start: 0.5, end: 0.9, type: "word" },
    { text: "Next", start: 1.0, end: 1.2, type: "word" }, { text: "after", start: 3.0, end: 3.2, type: "word" },
  ];
  assert.deepEqual(P.parseEleven({ words }, 0, 10).map((s) => s.t), ["Hello there.", "Next", "after"]);
});
test("whisper chunks: missing end borrows next start", () => {
  const segs = P.parseWhisperChunks([{ text: " a ", timestamp: [0, null] }, { text: "b", timestamp: [2, 3] }, { text: "", timestamp: [3, 4] }], 300, 30);
  assert.deepEqual(segs, [{ s: 300, e: 302, t: "a" }, { s: 302, e: 303, t: "b" }]);
});
test("api errors are readable and hint at fixes", () => {
  assert.equal(P.apiErrorText(401, JSON.stringify({ error: { message: "Invalid API Key" } })), "HTTP 401: Invalid API Key Check that the API key in Settings is right.");
  assert.match(P.apiErrorText(429, "slow down"), /rate limit/);
  assert.equal(P.apiErrorText(500, ""), "HTTP 500: request failed");
});
test("subtitles: srt, vtt, timed txt, plain txt", () => {
  const srt = "1\n00:00:01,000 --> 00:00:02,500\nHello <i>there</i>\n\n2\n00:01:00,000 --> 00:01:02,000\nSecond\nline\n";
  assert.deepEqual(P.parseSubs(srt), [{ s: 1, e: 2.5, t: "Hello there" }, { s: 60, e: 62, t: "Second line" }]);
  assert.deepEqual(P.parseTranscriptFile("WEBVTT\n\n00:05.000 --> 00:06.000\nvtt", "a.vtt", 0), [{ s: 5, e: 6, t: "vtt" }]);
  assert.deepEqual(P.parseTranscriptFile("[0:10] one\n[0:20] two", "t.txt", 0).map((x) => [x.s, x.e]), [[10, 20], [20, 25]]);
  assert.deepEqual(P.parseTranscriptFile("a\nb", "t.txt", 100).map((x) => x.s), [0, 50]);
  assert.equal(P.toSRT([{ s: 3661.5, e: 3662, t: "x" }]), "1\n01:01:01,500 --> 01:01:02,000\nx\n");
});
test("track roles: names first, then position", () => {
  assert.deepEqual(P.guessRoles([{ n: 1, name: "Mixed" }, { n: 2, name: "Mic" }, { n: 3, name: "Game" }]), { 1: "mixed", 2: "voice", 3: "game" });
  assert.deepEqual(P.guessRoles([{ n: 1, name: null }, { n: 2, name: null }, { n: 3, name: null }, { n: 4, name: null }]), { 1: "mixed", 2: "voice", 3: "game", 4: "ignore" });
  assert.deepEqual(P.guessRoles([{ n: 1, name: "Game audio" }, { n: 2, name: "Commentary" }]), { 1: "game", 2: "voice" });
  assert.deepEqual(P.guessRoles([{ n: 1, name: null }]), { 1: "mixed" });
});
test("which tracks a clip keeps / transcribes", () => {
  const t = [{ n: 1, name: null }, { n: 2, name: null }, { n: 3, name: null }];
  const r = { 1: "mixed", 2: "voice", 3: "game" };
  assert.equal(P.transcribeTrack(t, r), 2);
  assert.deepEqual(P.keepTracks("clean", t, r), [3]);
  assert.deepEqual(P.keepTracks("commentary", t, r), [1]);
  assert.deepEqual(P.keepTracks("all", t, { ...r, 3: "ignore" }), [1, 2]);
  assert.deepEqual(P.keepTracks("commentary", t, { 1: "game", 2: "voice", 3: "ignore" }), [1, 2]);
  assert.equal(P.encodeTrack("clean", t, { 1: "mixed", 2: "voice", 3: "ignore" }), null);
  assert.equal(P.encodeTrack("commentary", t, r), 1);
});
test("browser ETA scales with model and device", () => {
  const [glo, ghi] = P.browserEta(3600, "Xenova/whisper-tiny", true);
  const [clo] = P.browserEta(3600, "Xenova/whisper-small", false);
  assert.ok(glo < ghi && ghi < clo);
});

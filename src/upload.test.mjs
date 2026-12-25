// Runs real git against a local stand-in for GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clipLimit, gitUpload, mediaName, parseRepo, problemOf, repoSite, uploadPage } from "./upload.ts";

const sh = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" }).trim();
const run = (args) => new Promise((res, rej) => {
  const p = spawn("git", args); let stdout = "", stderr = "";
  p.stdout.on("data", (d) => (stdout += d)); p.stderr.on("data", (d) => (stderr += d));
  p.on("error", rej); p.on("close", (code) => res({ code, stdout, stderr }));
});
function hub() {
  const root = mkdtempSync(join(tmpdir(), "upload-")), bare = join(root, "hub.git"), work = join(root, "work");
  sh(root, "init", "-q", "--bare", "-b", "main", bare); sh(bare, "config", "uploadpack.allowFilter", "true");
  sh(root, "clone", "-q", bare, work); sh(work, "checkout", "-qB", "main");
  writeFileSync(join(work, "README.md"), "hello\n"); writeFileSync(join(work, "other.html"), "other\n");
  sh(work, "add", "-A"); sh(work, "commit", "-qm", "start"); sh(work, "push", "-q", "origin", "main");
  const dir = join(root, "app copy"), up = (file, text, r = run) => gitUpload({ run: r, dir, url: `file://${bare}`, owner: "Someone", files: [file], folder: file.replace(/\.html$/, ""), message: `Add ${file}`, write: async () => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), text); } });
  const review = (files, r = run) => gitUpload({ run: r, dir, url: `file://${bare}`, owner: "Someone", files: Object.keys(files), folder: "game", message: "Add game", write: async () => { mkdirSync(join(dir, "game"), { recursive: true }); for (const [f, d] of Object.entries(files)) writeFileSync(join(dir, f), d); } });
  return { root, bare, work, up, review, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("repository addresses", () => {
  for (const v of ["me/reviews", "https://github.com/me/reviews", "https://github.com/me/reviews.git", " github.com/me/reviews/tree/main "]) assert.deepEqual(parseRepo(v), { owner: "me", name: "reviews" }, v);
  for (const v of ["", "reviews", "https://example.com/me/reviews", "me/..", "-x/y z"]) assert.equal(parseRepo(v), null, v);
  assert.equal(repoSite({ owner: "MeToo", name: "reviews" }), "https://metoo.github.io/reviews");
  assert.equal(repoSite({ owner: "MeToo", name: "metoo.github.io" }), "https://metoo.github.io");
  assert.equal(uploadPage({ owner: "me", name: "reviews" }), "https://github.com/me/reviews/upload/main");
});

test("clips shrink only as far as they must", () => {
  assert.equal(clipLimit([1, 2, 3], 10), Infinity);
  assert.equal(clipLimit([1, 9, 9], 11), 5);
  assert.equal(clipLimit([5], -1), 0);
});

test("adds a review and keeps every other file", async () => {
  const h = hub();
  try {
    await h.up("game.html", "one\r\n");
    assert.deepEqual(sh(h.bare, "ls-tree", "--name-only", "main").split("\n"), ["README.md", "game.html", "other.html"]);
    assert.equal(execFileSync("git", ["show", "main:game.html"], { cwd: h.bare, encoding: "utf8" }), "one\r\n");
    assert.equal(sh(h.bare, "log", "-1", "--format=%an %ae", "main"), "Someone Someone@users.noreply.github.com");
    // Changed on GitHub in the meantime, by the drag-in page for example.
    sh(h.work, "pull", "-q", "origin", "main"); sh(h.work, "rm", "-q", "other.html"); writeFileSync(join(h.work, "new.html"), "new"); sh(h.work, "add", "-A"); sh(h.work, "commit", "-qm", "x"); sh(h.work, "push", "-q", "origin", "main");
    await h.up("game.html", "two");
    assert.deepEqual(sh(h.bare, "ls-tree", "--name-only", "main").split("\n"), ["README.md", "game.html", "new.html"]);
    assert.equal(sh(h.bare, "show", "main:game.html"), "two");
    const n = sh(h.bare, "rev-list", "--count", "main");
    await h.up("game.html", "two");
    assert.equal(sh(h.bare, "rev-list", "--count", "main"), n, "the same page again adds nothing");
  } finally { h.done(); }
});

test("a clip that didn't change isn't sent again, and one the page dropped is taken out", async () => {
  const h = hub(), clip = () => randomBytes(3e6), a = clip(), b = clip(), c = clip(), name = async (d) => `game/${await mediaName("clip", new Blob([d], { type: "video/mp4" }))}`;
  const [A, B, C] = await Promise.all([a, b, c].map(name)), size = () => +/size-pack: (\d+)/.exec((sh(h.bare, "repack", "-adq"), sh(h.bare, "count-objects", "-v")))[1] * 1024;
  let sent = 0; const spy = async (args) => { if (!args.includes("push")) return run(args); const r = await run(args.map((x) => (x === "-q" ? "--progress" : x))); sent = /Writing objects:.*?, ([\d.]+) (\w+)/.exec(r.stderr.split("\r").pop()); return r; };
  try {
    assert.match(A, /^game\/clip-[0-9a-f]{16}\.mp4$/); assert.equal(await name(a), A);
    await h.review({ "game.html": "one", [A]: a, [B]: b });
    // The reviewer's own file in that folder stays.
    sh(h.work, "pull", "-q", "origin", "main"); writeFileSync(join(h.work, "game/notes.txt"), "mine"); sh(h.work, "add", "-A"); sh(h.work, "commit", "-qm", "n"); sh(h.work, "push", "-q", "origin", "main");
    const before = size();
    await h.review({ "game.html": "two", [A]: a, [B]: b }, spy);
    assert.match(sent[2], /^(bytes|KiB)$/, `sent ${sent[1]} ${sent[2]}`); assert.ok(size() - before < 1e5);
    await h.review({ "game.html": "three", [A]: a, [C]: c }, spy);
    assert.ok(size() - before < 3.2e6);
    assert.deepEqual(sh(h.bare, "ls-tree", "-r", "--name-only", "main").split("\n"), ["README.md", ...[A, C].sort(), "game/notes.txt", "game.html", "other.html"].sort());
    // Also from a computer that never uploaded before.
    rmSync(join(h.root, "app copy"), { recursive: true });
    const n = size(); await h.review({ "game.html": "four", [A]: a, [C]: c }, spy);
    assert.match(sent[2], /^(bytes|KiB)$/, `sent ${sent[1]} ${sent[2]}`); assert.ok(size() - n < 1e5);
  } finally { h.done(); }
});

test("a review with a new address leaves nothing at the old one", async () => {
  const h = hub(), clip = `clip-${"a".repeat(16)}.mp4`;
  try {
    await h.review({ "game.html": "one", [`game/${clip}`]: Buffer.from("x") });
    await gitUpload({ run, dir: join(h.root, "app copy"), url: `file://${h.bare}`, owner: "Someone", files: ["new.html", `new/${clip}`], folder: "new", was: ["game"], message: "Move", write: async () => {
      mkdirSync(join(h.root, "app copy/new"), { recursive: true }); writeFileSync(join(h.root, "app copy/new.html"), "one"); writeFileSync(join(h.root, "app copy/new", clip), "x"); } });
    assert.deepEqual(sh(h.bare, "ls-tree", "-r", "--name-only", "main").split("\n"), ["README.md", "new.html", `new/${clip}`, "other.html"]);
  } finally { h.done(); }
});

test("tries again when the repository changes during the upload", async () => {
  const h = hub(); let once = true;
  try {
    await h.up("game.html", "one", async (args) => {
      if (args.includes("push") && once) { once = false; writeFileSync(join(h.work, "late.html"), "late"); sh(h.work, "add", "-A"); sh(h.work, "commit", "-qm", "late"); sh(h.work, "push", "-q", "origin", "main"); }
      return run(args);
    });
    assert.deepEqual(sh(h.bare, "ls-tree", "--name-only", "main").split("\n"), ["README.md", "game.html", "late.html", "other.html"]);
  } finally { h.done(); }
});

test("says why an upload failed", async () => {
  const h = hub();
  try {
    await assert.rejects(h.up("a.html", "a", async () => { throw new Error("spawn git ENOENT"); }), (e) => e.problem === "no-git");
    await assert.rejects(h.up("a.html", "a", async (a) => (a.includes("push") ? { code: 128, stdout: "", stderr: "fatal: could not read Username for 'https://github.com'" } : run(a))), (e) => e.problem === "login");
  } finally { h.done(); }
  assert.equal(problemOf("fatal: unable to access 'x': The requested URL returned error: 403"), "login");
  assert.equal(problemOf("fatal: unable to access 'x': Could not resolve host: github.com"), "network");
  assert.equal(problemOf("EPERM: no"), "other");
});

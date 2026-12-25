// Runs real git against a local stand-in for GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clipLimit, gitUpload, parseRepo, problemOf, repoSite, uploadPage } from "./upload.ts";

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
  const dir = join(root, "app copy"), up = (file, text, r = run) => gitUpload({ run: r, dir, url: `file://${bare}`, owner: "Someone", file, message: `Add ${file}`, write: async () => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), text); } });
  return { root, bare, work, up, done: () => rmSync(root, { recursive: true, force: true }) };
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

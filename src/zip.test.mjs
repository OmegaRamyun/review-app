// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zip, crc32 } from "./zip.ts";

test("crc32 known value", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});
test("zip round-trips through unzip", (t) => {
  let has = true;
  try { execFileSync("unzip", ["-v"], { stdio: "ignore" }); } catch { has = false; }
  if (!has) return t.skip("unzip not installed");
  const d = mkdtempSync(join(tmpdir(), "zip-"));
  const bin = new Uint8Array(1000).map((_, i) => i % 251);
  writeFileSync(join(d, "a.zip"), zip([{ name: "index.html", data: "<h1>hi ✦</h1>" }, { name: "game/shots/x.jpg", data: bin }, { name: "index.html", data: "dupe" }]));
  assert.match(execFileSync("unzip", ["-t", join(d, "a.zip")]).toString(), /No errors detected/);
  execFileSync("unzip", ["-o", "-q", join(d, "a.zip"), "-d", join(d, "out")]);
  assert.equal(readFileSync(join(d, "out/index.html"), "utf8"), "<h1>hi ✦</h1>");
  assert.deepEqual(new Uint8Array(readFileSync(join(d, "out/game/shots/x.jpg"))), bin);
});

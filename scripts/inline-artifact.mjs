// Folds the artifact build (dist-artifact/) into ONE complete HTML document for a Claude Artifact:
// title, viewport and desktop manifest first, CSS and JS inlined. Output: dist-artifact/aggy-exegesis.html
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = "dist-artifact";
const html = readFileSync(join(dir, "index.html"), "utf8");
const css = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\.?\/?([^"]+)"[^>]*>/g)].map((m) => readFileSync(join(dir, m[1]), "utf8")).join("\n");
const jsFiles = [...html.matchAll(/<script[^>]+src="\.?\/?([^"]+)"[^>]*><\/script>/g)].map((m) => m[1]);
if (jsFiles.length !== 1) throw new Error(`expected exactly one script, found ${jsFiles.length}`);
const js = readFileSync(join(dir, jsFiles[0]), "utf8").replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
const workers = readdirSync(join(dir, "assets")).filter((f) => /worker/i.test(f));
if (workers.length) throw new Error("artifact build still contains a worker file: " + workers.join(", "));
const body = html.match(/<body>([\s\S]*)<\/body>/)[1].replace(/<script[^>]+src="[^"]+"[^>]*><\/script>/g, "").trim();
const out = [
  "<!DOCTYPE html>",
  '<html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
  "<title>Aggy Exegesis</title>",
  '<meta name="claude:search" content="Game review maker. Drop in a gameplay recording, stream VOD, audio file or transcript; Claude writes a first draft sorted into sections such as Character, Camera, Controls, The Good and The Bad, with timestamps and quotes. The person then edits it, cuts clips and shares it. Pink interface with the review set like an annotated page. Also known as a playtest feedback or VOD review tool.">',
  '<meta name="claude:viewport-fit-sides" content="cover">',
  '<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access"]}</script>',
  // Keep clear of the phone app's top and bottom bars.
  `<style>\n${css}\n:root{--inset-y:calc(env(safe-area-inset-top,0px) + env(safe-area-inset-bottom,0px))}body{padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}\n</style></head><body>`,
  body,
  `<script type="module">\n${js}\n</script></body></html>`,
  "",
].join("\n");
writeFileSync(join(dir, "aggy-exegesis.html"), out);
console.log(`dist-artifact/aggy-exegesis.html — ${(out.length / 1024).toFixed(0)} KB`);

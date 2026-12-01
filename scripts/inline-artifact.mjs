// Folds the artifact build (dist-artifact/) into ONE HTML file for a Claude Artifact:
// no doctype/html/head/body (the artifact viewer adds its own), title + viewport meta +
// desktop manifest first, CSS and JS inlined. Output: dist-artifact/aggy-exegesis.html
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
  "<title>Aggy Exegesis</title>",
  '<meta name="claude:viewport-fit-sides" content="cover">',
  '<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access"]}</script>',
  `<style>\n${css}\n</style>`,
  body,
  `<script type="module">\n${js}\n</script>`,
  "",
].join("\n");
writeFileSync(join(dir, "aggy-exegesis.html"), out);
console.log(`dist-artifact/aggy-exegesis.html — ${(out.length / 1024).toFixed(0)} KB`);

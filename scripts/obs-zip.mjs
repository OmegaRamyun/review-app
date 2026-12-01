// Packs obs-profile/ into public/obs-profile.zip (the app's "Download a ready-made OBS profile" link).
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { zip } from "../src/zip.ts";

const root = "obs-profile";
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const entries = walk(root).map((f) => ({ name: relative(root, f).replace(/\\/g, "/"), data: new Uint8Array(readFileSync(f)) }));
writeFileSync("public/obs-profile.zip", zip(entries, new Date("2026-12-01T12:00:00Z")));
console.log("public/obs-profile.zip —", entries.map((e) => e.name).join(", "));

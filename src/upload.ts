// Upload one review page to a GitHub repository with the computer's own git, so the app never
// needs a token. No DOM: the caller passes in how to run git and write a file (see upload.test.mjs).

export interface Repo { owner: string; name: string }

/** "you/reviews" or any github.com link to it. */
export function parseRepo(v: string): Repo | null {
  const m = v.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "").match(/^([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?(?:\/.*)?$/i);
  return m && !/^\.+$/.test(m[2]) ? { owner: m[1], name: m[2] } : null;
}
export function repoSite(r: Repo): string {
  const host = `${r.owner.toLowerCase()}.github.io`;
  return `https://${host}${r.name.toLowerCase() === host ? "" : `/${r.name}`}`;
}
export const uploadPage = (r: Repo) => `https://github.com/${r.owner}/${r.name}/upload/main`;

/** GitHub's upload page takes 25 MB a file. A little room to spare. */
export const DRAG_LIMIT = 24.5e6;

const KINDS: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "font/woff2": "woff2" };
/** The name comes from what is in the file, so a clip that didn't change keeps its name and is stored once. */
export async function mediaName(kind: "clip" | "picture" | "font", b: Blob): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", await b.arrayBuffer()));
  return `${kind}-${[...h.slice(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join("")}.${KINDS[b.type.split(";")[0]] ?? "bin"}`;
}
const OURS = /^(?:clip|picture|font)-[0-9a-f]{16}\.[a-z0-9]+$/;

/** The largest size each clip may have so that all of them fit in `budget`. Small clips stay as they are. */
export function clipLimit(sizes: readonly number[], budget: number): number {
  const s = [...sizes].sort((a, b) => a - b);
  let left = budget;
  for (let i = 0; i < s.length; i++) {
    const share = left / (s.length - i);
    if (s[i] > share) return Math.max(0, Math.floor(share));
    left -= s[i];
  }
  return Infinity;
}

export type RunGit = (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;
export type UploadProblem = "no-git" | "login" | "network" | "other";
export class UploadError extends Error {
  problem: UploadProblem;
  constructor(problem: UploadProblem, detail: string) { super(detail); this.problem = problem; }
}
export function problemOf(text: string): UploadProblem {
  if (/ENOENT|not recognized|command not found|xcrun|xcode-select/i.test(text)) return "no-git";
  if (/could not read (?:Username|Password)|Authentication failed|Permission to .* denied|returned error: 40[13]|Repository not found|terminal prompts disabled/i.test(text)) return "login";
  if (/Could not resolve host|unable to access|timed out|Connection/i.test(text)) return "network";
  return "other";
}

/**
 * Put a review on the repository's main branch: its page, and its clips and pictures in a folder beside it.
 * Works in a small private copy that never downloads the other reviews, and sends only the files GitHub
 * doesn't have. Clips the page no longer uses are taken out of its folder. Nothing else is touched.
 */
export async function gitUpload(o: { run: RunGit; write: () => Promise<void>; dir: string; url: string; owner: string; files: readonly string[]; folder: string; was?: readonly string[]; message: string }): Promise<void> {
  const git = async (args: string[], okToFail = false) => {
    let r;
    try { r = await o.run(["-C", o.dir, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "commit.gpgsign=false", ...args]); }
    catch (e) { const t = String((e as Error)?.message || e); throw new UploadError(problemOf(t), t); }
    if (r.code !== 0 && !okToFail) { const t = r.stderr.trim() || `git ${args[0]} stopped with code ${r.code}`; throw new UploadError(problemOf(t), t); }
    return r;
  };
  await o.write(); // makes the folder too
  await git(["init", "-q"]);
  if ((await git(["remote", "set-url", "origin", o.url], true)).code !== 0) await git(["remote", "add", "origin", o.url]);
  for (let attempt = 0; ; attempt++) {
    await git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", "main"]);
    await git(["update-ref", "--no-deref", "HEAD", "FETCH_HEAD"]);
    await git(["read-tree", "HEAD"]);
    // Everything this app put there for this review, also under the addresses it had before.
    const homes = [o.folder, ...(o.was ?? [])];
    const there = (await git(["ls-files", "--", ...homes.flatMap((h) => [`${h}/`, `${h}.html`])])).stdout.split("\n").map((f) => f.trim()).filter(Boolean);
    const old = there.filter((f) => !o.files.includes(f) && homes.some((h) => f === `${h}.html` || (f.startsWith(`${h}/`) && OURS.test(f.slice(h.length + 1)))));
    // Windows allows only so long a command.
    for (let i = 0; i < old.length; i += 100) await git(["update-index", "--force-remove", "--", ...old.slice(i, i + 100)]);
    for (let i = 0; i < o.files.length; i += 100) await git(["add", "-f", "--", ...o.files.slice(i, i + 100)]);
    if ((await git(["diff", "--cached", "--quiet", "HEAD"], true)).code === 0) return; // already there
    // GitHub's no-reply address, so the person's own email doesn't end up in a public repository.
    await git(["-c", `user.name=${o.owner}`, "-c", `user.email=${o.owner}@users.noreply.github.com`, "commit", "-q", "--no-verify", "-m", o.message]);
    const p = await git(["push", "-q", "--no-verify", "origin", "HEAD:refs/heads/main"], true);
    if (p.code === 0) return;
    // Someone changed the repository in between: take the new version and try again.
    if (attempt < 2 && /rejected|fetch first|non-fast-forward/i.test(p.stderr)) continue;
    throw new UploadError(problemOf(p.stderr), p.stderr.trim());
  }
}

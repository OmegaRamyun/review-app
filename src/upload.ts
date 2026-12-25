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

/** GitHub's upload page takes 25 MB a file, and git 100 MB. Both with a little room to spare. */
export const DRAG_LIMIT = 24.5e6, GIT_LIMIT = 95e6;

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
 * Add or replace one file on the repository's main branch. Works in a small private copy that never
 * downloads the other reviews. Every other file on the branch is left as it is.
 */
export async function gitUpload(o: { run: RunGit; write: () => Promise<void>; dir: string; url: string; owner: string; file: string; message: string }): Promise<void> {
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
    await git(["add", "-f", "--", o.file]);
    if ((await git(["diff", "--cached", "--quiet", "HEAD", "--", o.file], true)).code === 0) return; // already there
    // GitHub's no-reply address, so the person's own email doesn't end up in a public repository.
    await git(["-c", `user.name=${o.owner}`, "-c", `user.email=${o.owner}@users.noreply.github.com`, "commit", "-q", "--no-verify", "-m", o.message]);
    const p = await git(["push", "-q", "--no-verify", "origin", "HEAD:refs/heads/main"], true);
    if (p.code === 0) return;
    // Someone changed the repository in between: take the new version and try again.
    if (attempt < 2 && /rejected|fetch first|non-fast-forward/i.test(p.stderr)) continue;
    throw new UploadError(problemOf(p.stderr), p.stderr.trim());
  }
}

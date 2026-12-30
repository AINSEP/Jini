/** Commit-pinned public GitHub import with one request/body deadline, byte caps and refused redirects. */
import { MAX_SKILL_BYTES, MAX_SKILL_FILES, MAX_SKILL_FILE_BYTES, decodeSkillBase64, SkillInputError } from "./validation.js";
import type { SkillUploadFile } from "@jini-ai/core/contracts/site/skills-install";
import type { SkillFetchPort } from "./ports.js";
import { createGitHubJsonReader, createGitHubValueReader, gitHubRepoApiBase, type GitHubJson } from "./adapters/github-rest.js";

export interface GitHubSkillSource { readonly githubUrl: string; readonly commit: string }

/** Compatibility provenance check; preserves the original regex coercion of commit values.
 * @deprecated Hosts using source injection must supply their provider's validateSource predicate.
 * @complexity O(commit length), bounded by the state reader's 8 KiB record limit.
 */
export function validateGitHubSkillSource({ source }: { source: unknown }, _optional: Record<string, never> = {}): boolean {
  const value = source as GitHubSkillSource | null;
  return !!value && typeof value.githubUrl === "string" && /^[a-f0-9]{40}$/.test(value.commit);
}

const URL_HELP = "Use an HTTPS GitHub repository URL, optionally ending in /tree/ref/skill-folder.";
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const SEGMENT_PATTERN = /^[a-zA-Z0-9_.-]+$/;
const SKILL_FILE_PATTERN = /^(SKILL\.md|README\.md|LICENSE|(?:references|scripts|assets)\/.*)$/;
const REGULAR_FILE_MODES = ["100644", "100755"];


/** Restricts every request to api.github.com, disallows redirects, pins one immutable commit.
 * @deprecated Inject fetchSource and use normalized url input instead.
 * `at` fetches that commit instead of the URL's ref.
 * @complexity O(files + downloaded bytes), at most 256 file requests and 8 MiB decoded content.
 */
export async function fetchGitHubSkill({ githubUrl, fetch: fetchImpl }: { githubUrl: string; fetch: SkillFetchPort }, { at }: { at?: string } = {}) {
  const { owner, repo, ref, prefix } = parseGitHubSkillUrl({ githubUrl });
  const base = gitHubRepoApiBase({ owner, repo });
  // One deadline for the whole fetch, including streaming response bodies.
  const json = createGitHubJsonReader({ fetch: fetchImpl, signal: AbortSignal.timeout(30_000) });
  const commit = (await json(`${base}/commits/${encodeURIComponent(at ?? ref)}`)).sha;
  if (typeof commit !== "string" || !SHA_PATTERN.test(commit)) throw new SkillInputError({ message: "GitHub returned an invalid commit." });
  const rows = await readTreeRows({ json, base, commit });
  const files = await downloadSkillFiles({ rows, prefix, base, json });
  return { files, source: { githubUrl, commit } satisfies GitHubSkillSource };
}

async function readTreeRows({ json, base, commit }: { json: GitHubJson; base: string; commit: string }): Promise<Record<string, unknown>[]> {
  const tree = await json(`${base}/git/trees/${commit}?recursive=1`);
  if (tree.truncated || !Array.isArray(tree.tree)) throw new SkillInputError({ message: "GitHub repository tree is incomplete. Choose a smaller skill repository." });
  return tree.tree as Record<string, unknown>[];
}

/** The newest commit on the URL's ref that changed the skill's folder. */
export async function latestGitHubSkillCommit({ githubUrl, fetch: fetchImpl }: { githubUrl: string; fetch: SkillFetchPort }, _optional: Record<string, never> = {}): Promise<string> {
  const { owner, repo, ref, prefix } = parseGitHubSkillUrl({ githubUrl });
  const query = new URLSearchParams({ per_page: "1", ...(ref === "HEAD" ? {} : { sha: ref }), ...(prefix ? { path: prefix.slice(0, -1) } : {}) });
  const read = createGitHubValueReader({ fetch: fetchImpl, signal: AbortSignal.timeout(30_000) });
  const commits = await read(`${gitHubRepoApiBase({ owner, repo })}/commits?${query}`);
  const commit = Array.isArray(commits) ? (commits[0] as { sha?: unknown } | undefined)?.sha : undefined;
  if (typeof commit !== "string" || !SHA_PATTERN.test(commit)) throw new SkillInputError({ message: "GitHub has no commit for this skill folder." });
  return commit;
}

/** One skill folder at one commit as blob ids, so copies can be compared before anything is downloaded. */
export async function openGitHubSkillTree({ githubUrl, fetch: fetchImpl, commit }: { githubUrl: string; fetch: SkillFetchPort; commit: string }, _optional: Record<string, never> = {}) {
  const { owner, repo, prefix } = parseGitHubSkillUrl({ githubUrl });
  const base = gitHubRepoApiBase({ owner, repo });
  const json = createGitHubJsonReader({ fetch: fetchImpl, signal: AbortSignal.timeout(30_000) });
  const files = new Map<string, string>();
  for (const row of await readTreeRows({ json, base, commit })) {
    const relative = selectSkillRow({ row, prefix });
    if (relative !== undefined) files.set(relative, readRegularBlobRow({ row }).sha);
  }
  const budget = { declared: 0, actual: 0 };
  return { files: files as ReadonlyMap<string, string>,
    /** The bytes of one blob, under the same size limits as an install. */
    read: async ({ sha }: { sha: string }): Promise<Buffer> =>
      Buffer.from(await downloadBlob({ url: `${base}/git/blobs/${sha}`, json, budget }), "base64") };
}

/** Accepts only https://github.com/owner/repo[/tree/ref[/folder…]] with plain segments; refuses before any request. */
function parseGitHubSkillUrl({ githubUrl }: { githubUrl: string }) {
  let url: URL;
  let parts: string[];
  try {
    url = new URL(githubUrl);
    parts = url.pathname.replace(/\/$/, "").split("/").slice(1).map(p => decodeURIComponent(p));
  } catch (error) { throw new SkillInputError({ message: URL_HELP }, { cause: error }); }
  if (!isGitHubOrigin({ url }) || !isSkillRepoPath({ parts })) throw new SkillInputError({ message: URL_HELP });
  const repo = parts[1]!.replace(/\.git$/, "");
  if (!repo) throw new SkillInputError({ message: URL_HELP });
  return { owner: parts[0]!, repo, ref: parts[3] ?? "HEAD", prefix: parts.length > 4 ? parts.slice(4).join("/") + "/" : "" };
}

/** Plain https://github.com with no port, credentials, query or fragment. */
function isGitHubOrigin({ url }: { url: URL }): boolean {
  const plainOrigin = url.protocol === "https:" && url.hostname === "github.com" && !url.port;
  const nothingExtra = !url.username && !url.password && !url.search && !url.hash;
  return plainOrigin && nothingExtra;
}

/** owner/repo, or owner/repo/tree/ref[/folder…]; every decoded segment is plain and never `.`/`..`. */
function isSkillRepoPath({ parts }: { parts: readonly string[] }): boolean {
  const shapeOk = parts.length === 2 || (parts.length >= 4 && parts[2] === "tree");
  return shapeOk && parts.every(p => SEGMENT_PATTERN.test(p) && p !== "." && p !== "..");
}

/** Checks each selected row, then fetches its blob, in tree order, under declared and decoded budgets. */
async function downloadSkillFiles({ rows, prefix, base, json }: { rows: readonly Record<string, unknown>[]; prefix: string; base: string; json: GitHubJson }): Promise<SkillUploadFile[]> {
  const files: SkillUploadFile[] = [];
  const budget = { declared: 0, actual: 0 };
  for (const row of rows) {
    const relative = selectSkillRow({ row, prefix });
    if (relative === undefined) continue;
    const { size, sha } = readRegularBlobRow({ row });
    budget.declared += size;
    if (budget.declared > MAX_SKILL_BYTES || files.length >= MAX_SKILL_FILES) throw new SkillInputError({ message: "GitHub skill exceeds 8 MiB or 256 files." });
    files.push({ path: relative, contentBase64: await downloadBlob({ url: `${base}/git/blobs/${sha}`, json, budget }) });
  }
  return files;
}

/** Path relative to the skill folder when the row is an allowed skill file, else undefined (skipped). */
function selectSkillRow({ row, prefix }: { row: Record<string, unknown>; prefix: string }): string | undefined {
  if (typeof row.path !== "string" || !row.path.startsWith(prefix)) return undefined;
  const relative = row.path.slice(prefix.length);
  if (!SKILL_FILE_PATTERN.test(relative) || row.type === "tree") return undefined;
  return relative;
}

/** Refuses non-regular entries (submodules, symlinks) and missing or oversized metadata. */
function readRegularBlobRow({ row }: { row: Record<string, unknown> }): { size: number; sha: string } {
  if (row.type !== "blob" || !REGULAR_FILE_MODES.includes(String(row.mode))) throw new SkillInputError({ message: "GitHub skills may contain only regular files." });
  const { size, sha } = row;
  const validSize = typeof size === "number" && !(size < 0 || size > MAX_SKILL_FILE_BYTES);
  if (!validSize || typeof sha !== "string" || !SHA_PATTERN.test(sha)) throw new SkillInputError({ message: "GitHub skill file exceeds its size limit or has invalid metadata." });
  return { size, sha };
}

/** Fetches one base64 blob, enforcing the 1 MiB file cap and 8 MiB decoded total. */
async function downloadBlob({ url, json, budget }: { url: string; json: GitHubJson; budget: { actual: number } }): Promise<string> {
  const blob = await json(url);
  if (blob.encoding !== "base64" || typeof blob.content !== "string") throw new SkillInputError({ message: "GitHub returned an invalid skill file." });
  const contentBase64 = blob.content.replace(/\s/g, "");
  budget.actual += decodeSkillBase64({ value: contentBase64 }, { maxBytes: MAX_SKILL_FILE_BYTES }).length;
  if (budget.actual > MAX_SKILL_BYTES) throw new SkillInputError({ message: "GitHub skill exceeds 8 MiB or 256 files." });
  return contentBase64;
}

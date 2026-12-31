import path from "node:path";
import { scanTrackedRepo, scanRepoHistory, type SecretScanViolation } from "./repo-secret-scan.js";

function listTrackedFiles({ repoRoot, runner }: { repoRoot: string; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] }, _optional: Record<string, never> = {}): string[] {
  const out = runner(["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" });
  return out.split("\0").filter(Boolean);
}

/** One tracked file's (or historical blob's) already-read, latin1-decoded content, ready to scan. */
interface ScannableContent {
  readonly text: string;
  readonly isBinary: boolean;
}

/** Reads one tracked file's content for scanning, or `null` if it should be skipped: a skipped
 *  binary-media extension, missing from disk (e.g. removed locally but not yet staged as
 *  deleted), not a regular file, or over the size cap (see file header). */
function readScannableFile({ repoRoot, relFile, fs, maxScanBytes }: { repoRoot: string; relFile: string; fs: Parameters<typeof scanRepoForSecrets>[0]["fs"]; maxScanBytes: number }, _optional: Record<string, never> = {}): ScannableContent | null {
  const absFile = path.join(repoRoot, relFile);
  let stat: ReturnType<Parameters<typeof scanRepoForSecrets>[0]["fs"]["statSync"]>;
  try {
    stat = fs.statSync(absFile);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > maxScanBytes) return null;

  const buf = fs.readFileSync(absFile);
  return { text: buf.toString("latin1"), isBinary: buf.subarray(0, 8000).includes(0) };
}

/** Real-repo scan: every tracked file (per `git ls-files`), latin1-decoded so binary content is
 *  scanned byte-for-byte alongside text (see file header). */
export function scanRepoForSecrets({ repoRoot, runner, fs, policy }: {
  repoRoot: string;
  runner: (args: readonly string[], options: { cwd: string; encoding: "utf8" | "latin1"; input?: string; maxBuffer?: number }) => string;
  fs: { statSync(file: string): { size: number; isFile(): boolean }; readFileSync(file: string): Buffer };
  policy: Parameters<typeof scanTrackedRepo>[0]["policy"];
}, _optional: Record<string, never> = {}): SecretScanViolation[] {
  return scanTrackedRepo({
    ports: {
      trackedPaths: () => listTrackedFiles({ repoRoot, runner }),
      readTracked: ({ file }) => readScannableFile({ repoRoot, relFile: file, fs, maxScanBytes: policy.maxScanBytes }),
    },
    policy,
  });
}

interface HistoricalBlob {
  readonly sha: string;
  /** Repo-root-relative path this blob was found under (its first-seen path — a blob can appear
   *  under multiple paths/commits; content, not path, is what's deduped on). */
  readonly path: string;
}

/** Every blob object reachable from any local branch or tag, deduped by blob SHA (a content hash,
 *  so identical file content is scanned exactly once regardless of how many commits or paths
 *  reference it). See file header's History scanning section. */
/** Parses `git rev-list --objects --all` output into a sha -> first-seen-path map. Commit objects
 *  (listed with no path suffix) are skipped; only the first path seen per sha is kept (content,
 *  not path, is what {@link listHistoricalBlobs} dedupes on). */
function parseObjectPaths({ objectsOut }: { objectsOut: string }, _optional = {}): Map<string, string> {
  const pathBySha = new Map<string, string>();
  for (const line of objectsOut.split("\n")) {
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) continue; // commit objects are listed with no path suffix
    const sha = line.slice(0, spaceIdx);
    const relPath = line.slice(spaceIdx + 1);
    if (relPath && !pathBySha.has(sha)) pathBySha.set(sha, relPath);
  }
  return pathBySha;
}

/** Parses `git cat-file --batch-check` output, keeping only blob objects — `rev-list --objects`
 *  also lists tree objects (which carry a path but aren't scannable file content). */
function filterBlobShas(
  { typeCheckOut, pathBySha }: { typeCheckOut: string; pathBySha: ReadonlyMap<string, string> },
  _optional = {}
): HistoricalBlob[] {
  const blobs: HistoricalBlob[] = [];
  for (const line of typeCheckOut.split("\n")) {
    if (!line) continue;
    const [sha, type] = line.split(" ");
    if (type === "blob" && sha !== undefined) {
      const path = pathBySha.get(sha);
      if (path === undefined) throw new Error(`Historical blob ${sha} has no source path`);
      blobs.push({ sha, path });
    }
  }
  return blobs;
}

/** Every path each blob was committed at. `rev-list --objects` prints one path per object, so the
 *  others come from the commit diffs (root and merge diffs included). */
function listPathsByBlob({ repoRoot, runner }: { repoRoot: string; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] }, _optional = {}): Map<string, string[]> {
  const out = runner(["log", "--all", "-m", "--root", "--no-renames", "--no-abbrev", "--format=", "--raw", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const pathsBySha = new Map<string, string[]>();
  // One record is `:<old mode> <new mode> <old sha> <new sha> <status>`, NUL, path, NUL.
  for (const [, sha, path] of out.matchAll(/:\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) [A-Z]\0([^\0]+)\0/g)) {
    // Deletions share the null object ID and contribute no new blob.
    if (!sha || !path || /^0+$/.test(sha)) continue;
    const paths = pathsBySha.get(sha);
    if (paths) paths.push(path);
    else pathsBySha.set(sha, [path]);
  }
  return pathsBySha;
}

/** A blob whose printed path the policy passes over is still scanned when the same bytes were also
 *  committed at a selected path, and is reported under that one. The extra Git call is only made
 *  when some blob needs it. */
function preferSelectedPaths(
  { blobs, selectPath, repoRoot, runner }: { blobs: HistoricalBlob[]; selectPath: (required: { file: string }) => boolean; repoRoot: string; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] },
  _optional = {}
): HistoricalBlob[] {
  if (blobs.every(({ path: file }) => selectPath({ file }))) return blobs;
  const pathsBySha = listPathsByBlob({ repoRoot, runner });
  return blobs.map((blob) => {
    if (selectPath({ file: blob.path })) return blob;
    const other = pathsBySha.get(blob.sha)?.find((file) => selectPath({ file }));
    return other === undefined ? blob : { sha: blob.sha, path: other };
  });
}

function listHistoricalBlobs({ repoRoot, runner }: { repoRoot: string; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] }, _optional = {}): HistoricalBlob[] {
  const objectsOut = runner(["rev-list", "--objects", "--all"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });

  const pathBySha = parseObjectPaths({ objectsOut });
  if (pathBySha.size === 0) return [];

  const shas = [...pathBySha.keys()];
  const typeCheckOut = runner(["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
    cwd: repoRoot,
    input: shas.join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });

  return filterBlobShas({ typeCheckOut, pathBySha });
}

/** True when a reply could not be held: past the runner's buffer or the engine's string length. */
function isOversizedReply(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ERR_STRING_TOO_LONG" || code === "ENOBUFS";
}

/** Reads every listed blob's content in one `git cat-file --batch` pass, latin1-decoded (same
 *  binary-preserving technique `scanRepoForSecrets` uses; see file header). Keyed by blob SHA.
 *  A reply too large to hold is read again as two halves; a single blob that large is skipped only
 *  when the size cap would have skipped it anyway. */
function readBlobContents(
  { repoRoot, shas, runner, maxScanBytes }: { repoRoot: string; shas: readonly string[]; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"]; maxScanBytes: number },
  _optional = {}
): Map<string, string> {
  if (shas.length === 0) return new Map();
  try {
    const out = runner(["cat-file", "--batch"], {
      cwd: repoRoot,
      input: shas.join("\n") + "\n",
      encoding: "latin1",
      maxBuffer: 512 * 1024 * 1024,
    });
    return parseBatchRecords({ out });
  } catch (error) {
    if (!isOversizedReply(error)) throw error;
    if (shas.length === 1) {
      const size = Number(runner(["cat-file", "-s", shas[0]!], { cwd: repoRoot, encoding: "utf8" }));
      if (size > maxScanBytes) return new Map();
      throw error;
    }
    const middle = Math.ceil(shas.length / 2);
    const read = (part: readonly string[]) => readBlobContents({ repoRoot, shas: part, runner, maxScanBytes });
    return new Map([...read(shas.slice(0, middle)), ...read(shas.slice(middle))]);
  }
}

function parseBatchRecords({ out }: { out: string }, _optional = {}): Map<string, string> {
  const contents = new Map<string, string>();
  let offset = 0;
  while (offset < out.length) {
    const headerEnd = out.indexOf("\n", offset);
    if (headerEnd === -1) break;
    const [sha, , sizeStr] = out.slice(offset, headerEnd).split(" ");
    // Malformed/unexpected batch records stop the scan rather than misparse.
    if (sha === undefined || sizeStr === undefined) return contents;
    const size = Number(sizeStr);
    const contentStart = headerEnd + 1;
    contents.set(sha, out.slice(contentStart, contentStart + size));
    offset = contentStart + size + 1; // +1 for the trailing newline git appends after each record
  }
  return contents;
}

/** Every distinct path any commit on any local branch/tag ever added or changed (merges included),
 *  sorted. Blob dedupe keys on content, so a credential-named file sharing its blob with another
 *  file never reaches the blob list under its own name; paths are listed separately. */
function listHistoricalPaths({ repoRoot, runner }: { repoRoot: string; runner: Parameters<typeof scanRepoForSecrets>[0]["runner"] }, _optional: Record<string, never> = {}): string[] {
  const out = runner(["log", "--all", "-m", "--no-renames", "--format=", "--name-only", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return [...new Set(out.split("\0").map((entry) => entry.replace(/^\n+/, "")).filter(Boolean))].sort();
}

/** History scan: every blob ever committed to any local branch/tag, not just the current tip.
 *  Closes the gap where a secret committed then removed in a later commit is still fully
 *  recoverable from `git log`/`git show` while `scanRepoForSecrets` (tip-only) reports clean.
 *  Reads historical blobs through the Git runner, without a working-tree filesystem port.
 *  `repoRoot` defaults to this repo but is overridable so tests can point it at a throwaway repo
 *  instead of mutating real history. */
export function scanGitHistoryForSecrets({ repoRoot, runner, policy }: Pick<Parameters<typeof scanRepoForSecrets>[0], 'repoRoot' | 'runner' | 'policy'>, _optional: Record<string, never> = {}): SecretScanViolation[] {
  return scanRepoHistory({
    ports: {
      historicalPaths: () => listHistoricalPaths({ repoRoot, runner }),
      historicalBlobs: () => preferSelectedPaths({ blobs: listHistoricalBlobs({ repoRoot, runner }), selectPath: policy.selectPath, repoRoot, runner }),
      readBlobContents: ({ shas }) => readBlobContents({ repoRoot, shas, runner, maxScanBytes: policy.maxScanBytes }),
    },
    policy,
  });
}

export function createRepoSecretCheck({ repoRoot, runner, fs, skipExtensions, maxScanBytes, exemptions, stdout, stderr, copy }: {
  repoRoot: string;
  runner: Parameters<typeof scanRepoForSecrets>[0]["runner"];
  fs: Parameters<typeof scanRepoForSecrets>[0]["fs"];
  skipExtensions: ReadonlySet<string>; maxScanBytes: number;
  exemptions: readonly { file: string; patternName: string; value: string }[];
  stdout: (text: string) => void; stderr: (text: string) => void;
  copy: { clean: string; tip: (count: number) => string; history: (count: number) => string; guidance: string };
}, _optional = {}) {
  function isAllowlisted({ file, patternName, value }: { file: string; patternName: string; value: string }, _optional = {}): boolean {
    return exemptions.some((e) => e.file === file && e.patternName === patternName && e.value === value);
  }
  const policy = { selectPath: ({ file }: { file: string }) => !skipExtensions.has(path.extname(file).toLowerCase()), maxScanBytes, isAllowlisted };
  const scanTip = (_required: Record<string, never> = {}, _optional = {}) => scanRepoForSecrets({ repoRoot, runner, fs, policy });
  const scanHistory = (_required: Record<string, never> = {}, _optional = {}) => scanGitHistoryForSecrets({ repoRoot, runner, policy });
  function run(_required: Record<string, never>, _optional = {}): 0 | 1 {
    const tipViolations = scanTip();
    const historyViolations = scanHistory();
    if (tipViolations.length === 0 && historyViolations.length === 0) {
      stdout(copy.clean);
      return 0;
    }
    if (tipViolations.length > 0) {
      stderr(copy.tip(tipViolations.length));
      for (const v of tipViolations) {
        stderr(`  - ${v.file}:${v.line} [${v.patternName}]`);
      }
    }
    if (historyViolations.length > 0) {
      stderr(copy.history(historyViolations.length));
      for (const v of historyViolations) {
        stderr(`  - ${v.file}:${v.line} [${v.patternName}]`);
      }
    }
    stderr(copy.guidance);
    return 1;
  }
  return { scanTip, scanHistory, isAllowlisted, run };
}

/** The one reader of a debt file at the trusted base commit, shared by the debt ratchets so editing
 * the JSON in the same change can never raise an allowance. A zero base (the first push of a new
 * branch) falls back to the parent of the push's first commit. Plain JS with a .d.mts so the .mjs
 * ratchets and the TypeScript guard both import it.
 */
import { spawnSync } from 'node:child_process';

function git({ root, args }) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  return result;
}

function readAtCommit({ root, commit, file }) {
  const listing = git({ root, args: ['ls-tree', '-r', '--name-only', commit, '--', file] });
  if (listing.status !== 0) throw new Error(`Cannot inspect debt base: ${listing.stderr.trim()}`);
  if (!listing.stdout.trim()) return null;
  const show = git({ root, args: ['show', `${commit}:${file}`] });
  if (show.status !== 0) throw new Error(`Cannot read debt base: ${show.stderr.trim()}`);
  return show.stdout;
}

/**
 * @param {{ root: string; file: string }} required Repository root and the debt file relative to it.
 * @param {{ baseRef?: string; firstCommit?: string; whenMissing?: (read: (file: string) => string | null) => unknown }} [optional]
 * Trusted base (default HEAD), with an optional way to derive initial debt from the same commit.
 * Initial adoption creates the first baseline. A caller can derive its ceiling from the base source.
 * @returns {unknown} The parsed JSON at the base, or the fallback result (null by default).
 * @throws {Error} When the base cannot be resolved or read: the ratchet fails closed.
 */
export function debtAtBase({ root, file }, { baseRef = 'HEAD', firstCommit = '', whenMissing } = {}) {
  let ref = baseRef || 'HEAD';
  if (/^0+$/.test(ref)) ref = firstCommit ? `${firstCommit}^` : 'HEAD^';
  const commit = git({ root, args: ['rev-parse', '--verify', `${ref}^{commit}`] });
  if (commit.status !== 0) throw new Error(`Cannot resolve debt base ${ref}: ${commit.stderr.trim()}`);
  const read = path => readAtCommit({ root, commit: commit.stdout.trim(), file: path });
  const source = read(file);
  return source === null ? whenMissing?.(read) ?? null : JSON.parse(source);
}

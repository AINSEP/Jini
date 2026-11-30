/** Read-only final-review aid. Usage: node --import tsx scripts/review-test-assertions.ts BASE HEAD -- PATH... */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main-module.js';
import { compareTestAssertions, selectAssertionReviewSample } from './lib/test-assertion-review.js';

type GitRead = (required: { args: string[] }) => string;
const root = fileURLToPath(new URL('../', import.meta.url));
const testFile = /\.(test|spec)\.[cm]?[jt]sx?$/;
const usage = 'Pass explicit repository-relative package, script or test paths after --';

function gitRead({ args }: { args: string[] }): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function validateScope({ paths }: { paths: string[] }): void {
  if (!paths.length) throw new Error(usage);
  for (const path of paths) {
    if (!path || /^[-/:]/.test(path) || path.includes('\\')) throw new Error(usage);
    if (path.split('/').some(part => part === '.' || part === '..' || part === '')) throw new Error(usage);
  }
}

export function reviewAssertionChanges(
  { base, head, paths }: { base: string; head: string; paths: string[] },
  { git = gitRead }: { git?: GitRead } = {},
) {
  validateScope({ paths });
  const prior = git({ args: ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`] }).trim();
  const current = git({ args: ['rev-parse', '--verify', '--end-of-options', `${head}^{commit}`] }).trim();
  // --no-renames keeps a moved/deleted test in the review instead of silently excluding its old assertions.
  const changed = git({ args: ['diff', '--name-status', '-z', '--no-renames', prior, current, '--', ...paths] }).split('\0');
  const files = [];
  for (let index = 0; index < changed.length - 1; index += 2) {
    const status = changed[index]!, file = changed[index + 1]!;
    if (!testFile.test(file)) continue;
    const before = status === 'A' ? '' : git({ args: ['show', `${prior}:${file}`] });
    const after = status === 'D' ? '' : git({ args: ['show', `${current}:${file}`] });
    files.push(compareTestAssertions({ file, before, after }));
  }
  return { base: prior, head: current, paths, files, sample: selectAssertionReviewSample({ files }) };
}

function main({ argv }: { argv: string[] }): void {
  const [base, head, separator, ...paths] = argv;
  if (!base || !head || separator !== '--') throw new Error(`Usage: review-test-assertions.ts BASE HEAD -- PATH...; ${usage}`);
  process.stdout.write(`${JSON.stringify(reviewAssertionChanges({ base, head, paths }), null, 2)}\n`);
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) main({ argv: process.argv.slice(2) });

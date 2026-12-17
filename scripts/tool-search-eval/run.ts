/**
 * Tool-search benchmark: which engine puts the right tool in front of an agent's `search_tools`?
 *
 * Usage:
 *   tsx scripts/tool-search-eval/run.ts                       # local data if present, else the fixture
 *   tsx scripts/tool-search-eval/run.ts --data <dir>          # catalogs/<app>.json + queries/<app>.jsonl
 *   tsx scripts/tool-search-eval/run.ts --fixture             # the committed synthetic fixture only
 *   tsx scripts/tool-search-eval/run.ts --engine-module ./my-engines.ts [--no-baseline]
 *   options: --out <file.json>  --fp-threshold 0.5  --limit 10
 *
 * The default data directory, `ADS-memory/.local-artifacts/tool-search-eval` (the main checkout's
 * when run from a worktree), is gitignored on
 * purpose: real app catalogs are private product text and this repository is public. Results are
 * written there too by default, because per-query rows quote the queries and tool ids.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainModule } from '../lib/is-main-module.js';
import { loadDataset } from './dataset.js';
import { BUILT_IN_ENGINES, loadEngineModule } from './engines.js';
import { evaluateEngine, type EngineReport } from './evaluate.js';
import { formatReport } from './report.js';
import type { EvalEngine } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const LOCAL_DATA_SUBPATH = 'ADS-memory/.local-artifacts/tool-search-eval';
export const FIXTURE_DIR = join(HERE, 'fixture');

/** The main checkout's root when this file runs from a git worktree, else null. */
function mainCheckoutRoot(): string | null {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const root = dirname(common);
    return root === REPO_ROOT ? null : root;
  } catch {
    return null;
  }
}

function hasData(dir: string): boolean {
  return existsSync(join(dir, 'catalogs')) && existsSync(join(dir, 'queries'));
}

/**
 * Local data lives in one gitignored folder per clone. A worktree has its own empty copy, so fall
 * back to the main checkout's folder before giving up on local data.
 */
export function localDataDir(): string {
  const own = join(REPO_ROOT, LOCAL_DATA_SUBPATH);
  if (hasData(own)) return own;
  const main = mainCheckoutRoot();
  return main && hasData(join(main, LOCAL_DATA_SUBPATH)) ? join(main, LOCAL_DATA_SUBPATH) : own;
}
export interface RunOptions {
  readonly dataDir: string;
  readonly engines: readonly EvalEngine[];
  readonly fpThreshold: number;
  readonly limit: number;
}

export interface RunResult {
  readonly generatedAt: string;
  readonly dataDir: string;
  readonly fpThreshold: number;
  readonly apps: readonly { readonly app: string; readonly tools: number; readonly queries: number; readonly meta: unknown }[];
  readonly engines: readonly EngineReport[];
}

export async function runBenchmark({ dataDir, engines, fpThreshold, limit }: RunOptions): Promise<RunResult> {
  const apps = loadDataset(dataDir);
  const reports: EngineReport[] = [];
  for (const engine of engines) reports.push(await evaluateEngine(engine, apps, { fpThreshold, limit }));
  return {
    generatedAt: new Date().toISOString(),
    dataDir,
    fpThreshold,
    apps: apps.map(({ app, tools, queries, meta }) => ({ app, tools: tools.length, queries: queries.length, meta })),
    engines: reports,
  };
}

function numberOption(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`--${name} must be a non-negative number, got "${value}"`);
  return parsed;
}

/** `--data` wins; then the local folder when it holds data; else the committed fixture. */
export function chooseDataDir({ data, fixture }: { data?: string | undefined; fixture?: boolean | undefined }): string {
  if (data) return resolve(data);
  const local = localDataDir();
  return !fixture && hasData(local) ? local : FIXTURE_DIR;
}

async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      data: { type: 'string' }, fixture: { type: 'boolean' }, out: { type: 'string' },
      'fp-threshold': { type: 'string' }, limit: { type: 'string' },
      'engine-module': { type: 'string', multiple: true }, 'no-baseline': { type: 'boolean' },
    },
  });
  const dataDir = chooseDataDir(values);
  const candidates = (await Promise.all((values['engine-module'] ?? []).map(loadEngineModule))).flat();
  const engines = [...(values['no-baseline'] ? [] : BUILT_IN_ENGINES), ...candidates];
  if (engines.length === 0) throw new Error('no engines to run: drop --no-baseline or pass --engine-module');
  const fpThreshold = numberOption(values['fp-threshold'], 0.5, 'fp-threshold');
  const result = await runBenchmark({ dataDir, engines, fpThreshold, limit: numberOption(values.limit, 10, 'limit') });
  const label = dataDir === FIXTURE_DIR ? 'fixture' : 'latest';
  const out = resolve(values.out ?? join(localDataDir(), 'results', `${label}.json`));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`data: ${dataDir}`);
  console.log(result.apps.map(a => `  ${a.app}: ${a.tools} tools, ${a.queries} queries`).join('\n'));
  console.log(`\n${formatReport(result.engines, { fpThreshold })}\n\nwrote ${out}`);
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { projectRoot } from './compiler.js';
import { checkGeneratedApp, type GeneratedAppFinding } from './index.js';
import { sourceMap } from './sources.js';

const run = promisify(execFile);

type LintOutput = {
  diagnostics: Array<{ filename: string; code: string; severity: string; labels?: Array<{ span?: { line?: number } }> }>;
};

async function stageSources(directory: string, files: ReadonlyMap<string, string>): Promise<string[]> {
  const paths: string[] = [];
  for (const [key, text] of files) {
    const relative = key.slice(projectRoot.length);
    const destination = join(directory, relative);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, text, { flag: 'wx' });
    paths.push('./' + relative);
  }
  return paths;
}

function reportLintFailure(error: unknown): string {
  // Exit 1 means ordinary lint findings. Infrastructure errors must fail the entire check.
  if (error instanceof Error && 'code' in error && error.code === 1 &&
      'stdout' in error && typeof error.stdout === 'string') {
    const report = JSON.parse(error.stdout) as LintOutput;
    // A failing process without findings is an incomplete check.
    if (report.diagnostics.length > 0) return error.stdout;
  }
  throw new Error('Oxlint did not complete', { cause: error });
}

/** Run the fixed Oxlint correctness rules over staged source as well as the source-only checks. */
export async function checkGeneratedAppWithOxlint(
  { sources }: { sources: Readonly<Record<string, string>> },
  { browser = false }: { browser?: boolean } = {},
): Promise<{ findings: GeneratedAppFinding[]; ok: boolean }> {
  const files = sourceMap(sources);
  const require = createRequire(import.meta.url);
  const executable = join(dirname(require.resolve('oxlint/package.json')), 'bin/oxlint');
  const directory = await mkdtemp(join(tmpdir(), 'generated-app-check-'));
  let output: string;
  try {
    const paths = await stageSources(directory, files);
    // Give the subprocess only the selected source and an explicit configuration with no project hooks.
    await writeFile(join(directory, 'lint.json'), '{}', { flag: 'wx' });
    output = await run(process.execPath, [
      executable, '-c', './lint.json', '--disable-nested-config', '--no-ignore',
      '--threads=1', '--format=json', '-D', 'no-debugger', ...paths,
    ], { cwd: directory, timeout: 15_000, maxBuffer: 1024 * 1024 }).then(result => result.stdout, reportLintFailure);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const { diagnostics } = JSON.parse(output) as LintOutput;
  // A caller can change its object during I/O. Check the exact corpus already staged.
  const snapshot = Object.fromEntries([...files].map(([path, text]) => [path.slice(projectRoot.length), text]));
  const standard = await checkGeneratedApp({ sources: snapshot }, { browser });
  const findings: GeneratedAppFinding[] = diagnostics.map(item => ({
    path: item.filename.replace(/^\.\//u, ''),
    line: item.labels?.[0]?.span?.line ?? 1,
    rule: item.code,
    severity: item.severity === 'error' ? 'error' : 'warning',
  }));
  return { findings: [...standard.findings, ...findings], ok: standard.ok && !findings.some(item => item.severity === 'error') };
}

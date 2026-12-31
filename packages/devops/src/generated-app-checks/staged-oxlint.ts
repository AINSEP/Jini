import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { projectRoot } from './compiler.js';

const run = promisify(execFile);

type LintOutput = {
  diagnostics: Array<{ message: string; filename: string; code: string; severity: string; labels?: Array<{ span?: { line?: number; column?: number; offset?: number; length?: number } }> }>;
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

export async function stagedOxlint(files: ReadonlyMap<string, string>, config: object, flags: string[] = []) {
  const require = createRequire(import.meta.url);
  const executable = join(dirname(require.resolve('oxlint/package.json')), 'bin/oxlint');
  const directory = await mkdtemp(join(tmpdir(), 'generated-app-check-'));
  let output: string;
  try {
    const paths = await stageSources(directory, files);
    // Give the subprocess only the selected source and an explicit configuration with no project hooks.
    await writeFile(join(directory, 'lint.json'), JSON.stringify(config), { flag: 'wx' });
    output = await run(process.execPath, [
      executable, '-c', './lint.json', '--disable-nested-config', '--no-ignore',
      '--threads=1', '--format=json', ...flags, ...paths,
    ], { cwd: directory, timeout: 15_000, maxBuffer: 1024 * 1024 }).then(result => result.stdout, reportLintFailure);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const { diagnostics } = JSON.parse(output) as LintOutput;
  return diagnostics;
}

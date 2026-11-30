import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import { captureSonarEvidence } from '../../development/quality/sonar-capture.mjs';

const temporaryRoots: string[] = [];
const provenance = {
  revision: 'a'.repeat(40), worktree: 'modified', capturedAt: '2026-11-30T12:00:00.000Z',
  nodeVersion: '24.0.0', eslintVersion: ESLint.version,
};

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function fixture({ source }: { source: string }) {
  const cwd = await mkdtemp(join(tmpdir(), 'jini-sonar-capture-'));
  temporaryRoots.push(cwd);
  await mkdir(join(cwd, 'packages/core/src'), { recursive: true });
  await writeFile(join(cwd, 'packages/core/src/probe.ts'), source);
  const eslint = new ESLint({
    cwd, errorOnUnmatchedPattern: false,
    overrideConfigFile: fileURLToPath(new URL('../../development/quality/eslint.sonar.config.mjs', import.meta.url)),
  });
  return { cwd, eslint, outputDirectory: join(cwd, 'evidence'), provenance };
}

async function readEvidence({ outputDirectory }: { outputDirectory: string }) {
  return {
    manifest: JSON.parse(await readFile(join(outputDirectory, 'manifest.json'), 'utf8')),
    report: JSON.parse(await readFile(join(outputDirectory, 'triage.json'), 'utf8')),
    summary: await readFile(join(outputDirectory, 'summary.txt'), 'utf8'),
  };
}

async function portableLauncher() {
  const cwd = await mkdtemp(join(tmpdir(), 'jini-sonar-launcher-'));
  temporaryRoots.push(cwd);
  await mkdir(join(cwd, 'scripts'));
  await mkdir(join(cwd, 'development/quality'), { recursive: true });
  const files = ['scripts/quality-sonar-capture.mjs', ...[
    'sonar-capture', 'sonar-report', 'sonar-formatter', 'sonar-triage-formatter',
  ].map(name => `development/quality/${name}.mjs`)];
  for (const file of files) {
    await copyFile(new URL(`../../${file}`, import.meta.url), join(cwd, file));
  }
  return join(cwd, files[0]!);
}

describe('SonarJS evidence capture', () => {
  it('captures advisory findings, provenance and matching summaries from one scan', async () => {
    const options = await fixture({ source: 'export const same = (value: boolean) => value && value;' });
    let scanCount = 0;
    const eslint = { async lintFiles(patterns: string[]) {
      scanCount += 1;
      expect(patterns).toEqual(['packages']);
      return options.eslint.lintFiles(patterns);
    } };
    expect(await captureSonarEvidence({ ...options, eslint })).toBe(0);
    const { manifest, report, summary } = await readEvidence(options);
    expect(scanCount).toBe(1);
    expect(manifest).toEqual({
      schemaVersion: 1, provenance, status: 'reported', exitCode: 0,
      config: 'development/quality/eslint.sonar.config.mjs', scope: ['packages'],
      files: { triage: 'triage.json', summary: 'summary.txt' },
    });
    expect(report.rules['sonarjs/no-identical-expressions']).toBe(1);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.toolingDiagnostics).toBe(0);
    expect(report.totals.files).toBe(1);
    expect(summary).toContain(`SonarJS: 1 files, ${report.totals.warnings} warnings, 0 errors`);
    expect(summary).toContain('sonarjs/no-identical-expressions: 1');
    expect(JSON.stringify({ manifest, report, summary })).not.toContain(options.cwd);
  });

  it('retains parser failures as incomplete evidence with a failing exit status', async () => {
    const options = await fixture({ source: 'export const broken = ;' });
    expect(await captureSonarEvidence(options)).toBe(1);
    const { manifest, report, summary } = await readEvidence(options);
    expect(manifest).toMatchObject({ provenance, status: 'incomplete', exitCode: 1 });
    expect(report.totals.errors).toBe(1);
    expect(report.diagnostics).toEqual([
      expect.objectContaining({ file: 'packages/core/src/probe.ts', ruleId: null, severity: 2, fatal: true }),
    ]);
    expect(summary).toContain('Incomplete analysis');
  });

  it('records incomplete evidence without failing advisory tooling warnings', async () => {
    const options = await fixture({ source: '// eslint-disable-next-line sonarjs/no-identical-expressions\nexport const same = (value: boolean) => value && value;' });
    expect(await captureSonarEvidence(options)).toBe(0);
    const { manifest, report } = await readEvidence(options);
    expect(manifest).toMatchObject({ status: 'incomplete', exitCode: 0 });
    expect(report.totals.toolingDiagnostics).toBe(1);
    expect(report.rules['sonarjs/no-identical-expressions']).toBe(1);
  });

  it('records scan setup failures without publishing private exception text', async () => {
    const options = await fixture({ source: 'export const ready = true;' });
    const eslint = { async lintFiles() { throw new Error(`credential=private at ${options.cwd}`); } };
    expect(await captureSonarEvidence({ ...options, eslint })).toBe(2);
    const output = await readFile(join(options.outputDirectory, 'manifest.json'), 'utf8');
    expect(JSON.parse(output)).toEqual({
      schemaVersion: 1, provenance, status: 'failed', exitCode: 2,
      config: 'development/quality/eslint.sonar.config.mjs', scope: ['packages'], files: null,
      failure: 'SonarJS scan could not finish; inspect ESLint configuration and installed dependencies.',
    });
    expect(output).not.toContain('credential=private');
    expect(output).not.toContain(options.cwd);
    await expect(readFile(join(options.outputDirectory, 'triage.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(options.outputDirectory, 'summary.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to overwrite an existing evidence directory before scanning', async () => {
    const options = await fixture({ source: 'export const ready = true;' });
    await mkdir(options.outputDirectory);
    await writeFile(join(options.outputDirectory, 'manifest.json'), 'previous evidence');
    let scanCount = 0;
    const eslint = { async lintFiles() { scanCount += 1; return []; } };
    await expect(captureSonarEvidence({ ...options, eslint })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(scanCount).toBe(0);
    expect(await readFile(join(options.outputDirectory, 'manifest.json'), 'utf8')).toBe('previous evidence');
  });

  it('marks a completed empty scan incomplete despite a successful command status', async () => {
    const options = await fixture({ source: 'export const ready = true;' });
    const eslint = { async lintFiles() { return []; } };
    expect(await captureSonarEvidence({ ...options, eslint })).toBe(0);
    const { manifest, report, summary } = await readEvidence(options);
    expect(manifest).toMatchObject({ status: 'incomplete', exitCode: 0 });
    expect(report.totals.files).toBe(0);
    expect(summary).toContain('No source files analyzed');
  });

  it('explains the required output directory before loading scanner dependencies', async () => {
    const command = await portableLauncher();
    const result = spawnSync(process.execPath, [command], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('Provide a new evidence directory: pnpm quality:sonar:capture --output-dir <new-directory>\n');
    expect(result.stderr).not.toContain(command);
  });

  it('withholds private invalid arguments even when scanner dependencies are absent', async () => {
    const command = await portableLauncher();
    const result = spawnSync(process.execPath, [command, '--credential=private-input'], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('SonarJS capture did not finish; check Git access, ESLint dependencies and --output-dir arguments. Exception details withheld.\n');
    expect(result.stderr).not.toContain('private-input');
    expect(result.stderr).not.toContain(command);
  });
});

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { captureSonarEvidence, sonarScanConfig } from '../development/quality/sonar-capture.mjs';

function readProvenance({ cwd, eslintVersion }) {
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  const revision = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], options).trim();
  // Only retain whether edits exist; porcelain paths can disclose workstation details.
  const modified = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], options).trim();
  return {
    revision, worktree: modified ? 'modified' : 'clean', capturedAt: new Date().toISOString(),
    nodeVersion: process.versions.node, eslintVersion,
  };
}

async function main() {
  const { values } = parseArgs({ options: { 'output-dir': { type: 'string' } } });
  if (!values['output-dir']) {
    console.error('Provide a new evidence directory: pnpm quality:sonar:capture --output-dir <new-directory>');
    return 2;
  }
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  // Load dependencies inside the redacted error boundary, after validating arguments.
  const { ESLint } = await import('eslint');
  const provenance = readProvenance({ cwd, eslintVersion: ESLint.version });
  const eslint = new ESLint({ cwd, overrideConfigFile: resolve(cwd, sonarScanConfig), errorOnUnmatchedPattern: false });
  const exitCode = await captureSonarEvidence({
    cwd, outputDirectory: resolve(values['output-dir']), eslint, provenance,
  });
  console.log(`SonarJS evidence saved; exit status ${exitCode}. Review manifest.json, including analysis status, before using totals.`);
  return exitCode;
}

try {
  process.exitCode = await main();
} catch (error) {
  const hints = {
    EEXIST: 'The evidence directory already exists; choose a new directory to preserve previous results.',
    ENOENT: 'A required path or Git executable is missing; check the checkout and evidence parent directory.',
    EACCES: 'Git or evidence-file access was denied; check checkout and output-directory permissions.',
    ENOSPC: 'Evidence files could not be saved because the output disk is full.',
    EROFS: 'Evidence files could not be saved because the output filesystem is read-only.',
  };
  // Do not echo exceptions or argv: parser, filesystem and subprocess errors can contain private values.
  console.error(hints[error?.code] ?? 'SonarJS capture did not finish; check Git access, ESLint dependencies and --output-dir arguments. Exception details withheld.');
  process.exitCode = 2;
}

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSonarReport } from './sonar-report.mjs';
import sonarSummary from './sonar-formatter.mjs';
import sonarTriage from './sonar-triage-formatter.mjs';

export const sonarScanConfig = 'development/quality/eslint.sonar.config.mjs';
const scope = ['packages'];

async function analyze({ eslint, cwd }) {
  let results;
  try {
    results = await eslint.lintFiles([...scope]);
  } catch {
    // Config exceptions can contain paths and credentials; preserve failure without copying their text.
    return {
      status: 'failed', exitCode: 2, files: null,
      failure: 'SonarJS scan could not finish; inspect ESLint configuration and installed dependencies.',
    };
  }
  const report = createSonarReport({ results, cwd });
  return {
    status: report.status, exitCode: report.totals.errors > 0 ? 1 : 0,
    files: { triage: 'triage.json', summary: 'summary.txt' },
    triage: sonarTriage(results, { cwd }), summary: sonarSummary(results, { cwd }),
  };
}

export async function captureSonarEvidence({ cwd, outputDirectory, eslint, provenance }) {
  // A new directory prevents a failed run from being paired with an older successful report.
  await mkdir(outputDirectory);
  const { triage, summary, ...outcome } = await analyze({ eslint, cwd });
  if (outcome.files) {
    await writeFile(join(outputDirectory, outcome.files.triage), triage, { flag: 'wx' });
    await writeFile(join(outputDirectory, outcome.files.summary), summary, { flag: 'wx' });
  }
  const manifest = {
    schemaVersion: 1, provenance, config: sonarScanConfig, scope, ...outcome,
  };
  // Write the manifest last: a directory without it is an interrupted capture, not usable evidence.
  await writeFile(join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  return outcome.exitCode;
}

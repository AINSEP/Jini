/** Exercise four reviewed fault mutations against their specific assertions, restoring source even on failure. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mutations = [
  { file: 'packages/core/src/contracts/server/json-route.ts',
    cwd: 'packages/core', test: 'src/contracts/server/__tests__/json-route-receipt.integration.test.ts',
    title: 'gives a described result exactly one owned HTTP incident',
    before: 'if (outcome) Object.defineProperty(answer, routeOutcome, { value: outcome });',
    after: "if (outcome === 'refused') Object.defineProperty(answer, routeOutcome, { value: outcome });" },
  { file: 'packages/provider-plugins/src/observability-sentry/sentry.ts',
    cwd: 'packages/provider-plugins', test: 'src/__tests__/observability-sentry.test.ts',
    title: 'tagged=true exports safe frames and omits message secrets, frame URL data, home paths and causes',
    before: 'const { attributes = {}, exactSecrets = [] } = context;',
    after: 'const { attributes = {} } = context; const exactSecrets: readonly string[] = [];' },
  { file: 'packages/diagnostics/src/observability/telemetry-test.ts',
    cwd: '.', test: 'scripts/__tests__/telemetry-deadline.contract.test.mjs',
    title: 'returns the healthy admission at the injected deadline even while another provider is pending',
    before: 'Promise.race([deadline, dispatch.then(', after: 'Promise.race([dispatch.then(' },
  { file: 'packages/ui/src/react/components/KitErrorBoundary.tsx',
    cwd: 'packages/ui', test: 'src/browser/__tests__/renderer-failure.integration.test.tsx',
    title: 'recovers from a root provider fault (before first commit: true) with one incident',
    before: 'onClick={() => { onRetry?.(); retry(); }}', after: 'onClick={() => { onRetry?.(); }}' },
];

export function runMutation({ file, before, after, title }, { run }) {
  const original = readFileSync(file, 'utf8');
  if (before === after || original.split(before).length !== 2) throw new Error(`Expected one reviewed mutation site in ${file}`);
  const status = () => run().find(result => result.fullName.endsWith(title))?.status;
  if (status() !== 'passed') throw new Error(`Control did not pass in ${title}`);
  try {
    writeFileSync(file, original.replace(before, after));
    if (status() !== 'failed') throw new Error(`Did not detect the mutation in ${title}`);
  } finally {
    writeFileSync(file, original);
  }
}

function runContract({ cwd, test, title }) {
  const temp = mkdtempSync(join(tmpdir(), 'jini-error-mutation-'));
  const json = join(temp, 'results.json');
  try {
    const pattern = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const result = spawnSync('pnpm', ['exec', 'vitest', 'run', test, '-t', pattern, '--reporter=json', `--outputFile=${json}`],
      { cwd, stdio: 'inherit', timeout: 90_000 });
    if (result.status !== 0 && result.status !== 1) throw new Error(`Contract runner did not complete for ${test}`);
    const assertions = JSON.parse(readFileSync(json, 'utf8')).testResults.flatMap(suite => suite.assertionResults);
    // A timeout is not a killed mutation. Each fixture must reach its observable assertion.
    return assertions.filter(assertion => !assertion.failureMessages.some(message => message.includes('Test timed out')));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main({ root }) {
  for (const mutation of mutations) {
    const cwd = join(root, mutation.cwd);
    runMutation({ ...mutation, file: join(root, mutation.file) }, { run: () => runContract({ ...mutation, cwd }) });
    console.log(`Detected mutation in ${mutation.file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main({ root: fileURLToPath(new URL('..', import.meta.url)) });

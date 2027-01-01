import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectWorkflow } from '../dist/ci-workflow/workflow.js';

const file = '.github/workflows/check.yml';
const runAfterFailure = '!cancelled()';
const expression = value => '${{ ' + value + ' }}';

function workflow(steps, strategy = '') {
  return `on: pull_request
jobs:
  verify:
    runs-on: ubuntu-latest
${strategy}    steps:
${steps}
`;
}

function step(run, when, name = 'check') {
  return `      - name: ${name}
${when === undefined ? '' : `        if: ${expression(when)}\n`}        run: ${run}`;
}

function fixture(steps, strategy) {
  return inspectWorkflow(file, workflow(steps.join('\n'), strategy));
}

const lint = `      - id: lint
        run: pnpm lint`;

for (const [name, when] of [
  ['implicit success', undefined],
  ['explicit success', 'success() && !cancelled()'],
  ['event condition with implicit success', "github.event_name == 'pull_request'"],
  ['prior check outcome', "!cancelled() && steps.lint.outcome == 'success'"],
  ['some matrix inputs still require success', "always() && (matrix.os == 'linux' || success())"],
]) {
  test(`reports a check skipped by ${name}`, () => {
    assert.deepEqual(fixture([lint, step('pnpm test', when)]).map(({ file, job, step, rule }) => ({ file, job, step, rule })),
      [{ file, job: 'verify', step: 'check', rule: 'check-skipped' }]);
  });
}

for (const [name, strategy] of [
  ['missing', ''],
  ['true', '      fail-fast: true\n'],
  ['string false', "      fail-fast: 'false'\n"],
  ['false', '      fail-fast: false\n'],
]) {
  test(`matrix fail-fast ${name}`, () => {
    const findings = fixture([lint], `    strategy:\n${strategy}      matrix: { node: [22, 24] }\n`);
    assert.deepEqual(findings.map(finding => finding.rule), name === 'false' ? [] : ['matrix-fail-fast']);
  });
}

for (const [run, error] of [
  ['pnpm exec vitest run --bail=1', /remove --bail/],
  ["pnpm exec vitest run '--bail'", /remove --bail/],
  ['pnpm -r run test', /recursive pnpm run requires --no-bail/],
  ['pnpm recursive run test --no-bail', /recursive pnpm run requires --no-bail/],
  ['CI=1 pnpm --recursive test', /recursive pnpm run requires --no-bail/],
  ['pnpm lint && pnpm test', /independently of &&/],
  ['CI=1 pnpm lint && pnpm test', /independently of &&/],
  ['pnpm exec vitest run --bail && npm publish', /remove --bail/],
  ['pnpm lint && echo done && pnpm test', /independently of &&/],
  ['pnpm -r --no-bail run test', undefined],
  ['pnpm install && pnpm test', undefined],
  ['bash setup.sh && pnpm test', undefined],
  ['sh -e "./scripts/setup-ci.sh" && pnpm test', undefined],
  ['bash scripts/check-setup.sh && pnpm test', /independently of &&/],
  ['echo "literal && --bail" # && --bail', undefined],
]) {
  test(`checks command ${run}`, () => {
    const findings = fixture([step(run, runAfterFailure)]);
    if (error) {
      assert.equal(findings.length, 1);
      assert.match(findings[0].reason, error);
    } else assert.deepEqual(findings, []);
  });
}

for (const run of ['npm publish', 'pnpm exec changeset publish', 'pnpm deploy', 'gh release create v1', 'git tag v1', 'git -c credential.helper="" push']) {
  test(`requires success for ${run}`, () => {
    assert.deepEqual(fixture([lint, step(run)]), []);
    assert.deepEqual(fixture([lint, step(run, 'always() && success()')]), []);
    assert.equal(fixture([lint, step(run, runAfterFailure)])[0].rule, 'release-after-failure');
  });
}

for (const runner of ['site-tool', './scripts/site-tool.sh']) {
  test(`requires success for the deploy runner ${runner}`, () => {
    for (const prefix of ['', 'npx ', 'pnpm exec ', 'npm exec ']) {
      const run = `${prefix}${runner} deploy`;
      assert.equal(fixture([lint, step(run, runAfterFailure)])[0].rule, 'release-after-failure');
      assert.deepEqual(fixture([lint, step(`${run} --dry-run`, runAfterFailure)]), []);
    }
  });
}

test('distinguishes deployment from similarly named commands and shell output', () => {
  assert.equal(fixture([lint, step('CI=1 site-tool deploy', runAfterFailure)])[0].rule, 'release-after-failure');
  assert.deepEqual(fixture([lint, step('site-tool deploy-preview', runAfterFailure)]), []);
  assert.deepEqual(fixture([lint, step('echo deploy', runAfterFailure)]), []);
});

test('requires a success gate on deploy actions that run after checks', () => {
  const deploy = `      - uses: actions/deploy-pages@v4
        if: ${expression('always()')}`;
  assert.equal(fixture([lint, deploy])[0].rule, 'release-after-failure');
});

test('checks release steps downstream of a failed job', () => {
  const yaml = `${workflow([lint].join('\n'))}  publish:
    needs: verify
    if: ${expression('always()')}
    runs-on: ubuntu-latest
    steps:
${step('npm publish')}
`;
  assert.equal(inspectWorkflow(file, yaml)[0].rule, 'release-after-failure');
  assert.deepEqual(inspectWorkflow(file, yaml.replace('always()', "always() && needs.verify.result == 'success'")), []);
});

test('detects a check skipped through a prerequisite with implicit success', () => {
  const install = '      - id: install\n        run: pnpm install';
  const dependent = step('pnpm test', "!cancelled() && steps.install.outcome == 'success'");
  assert.equal(fixture([lint, install, dependent])[0].rule, 'check-skipped');
  assert.deepEqual(fixture([lint, install + '\n        if: ' + expression(runAfterFailure), dependent]), []);
});

test('allows checks to depend on explicitly marked setup', () => {
  const setup = '      - id: bootstrap\n        run: bash scripts/bootstrap.sh';
  const dependent = step('pnpm test', "!cancelled() && steps.bootstrap.outcome == 'success'");
  assert.equal(fixture([setup, dependent])[0].rule, 'check-skipped');
  assert.equal(fixture([setup + ' # ci-guard-setup:', dependent])[0].rule, 'check-skipped');
  assert.deepEqual(fixture([setup + ' # ci-guard-setup: installs dependencies', dependent]), []);
  const release = step('npm publish # ci-guard-setup: annotated release', 'always()');
  assert.equal(fixture([lint, release])[0].rule, 'release-after-failure');
});

test('recognizes when an explicit release prerequisite is skipped after failure', () => {
  const install = '      - id: install\n        run: pnpm install';
  const deploy = step('pnpm deploy', "always() && steps.install.outcome == 'success'");
  assert.deepEqual(fixture([lint, install, deploy]), []);
});

test('uses the raw outcome of a tolerated check when guarding release steps', () => {
  const tolerated = `${lint}\n        continue-on-error: true`;
  assert.equal(fixture([tolerated, step('git push')])[0].rule, 'release-after-failure');
  assert.deepEqual(fixture([tolerated, step('git push', "success() && steps.lint.outcome == 'success'")]), []);
});

test('does not use a branch predicate as a success gate', () => {
  const condition = "success() || (always() && github.ref == 'refs/heads/main')";
  assert.equal(fixture([lint, step('npm publish', condition)])[0].rule, 'release-after-failure');
});

test('checkout, toolchain and install steps may keep implicit success', () => {
  assert.deepEqual(fixture([
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    step('pnpm install'),
  ]), []);
});

test('allows a check explicitly gated on setup and the event', () => {
  assert.deepEqual(fixture([
    '      - id: install\n        run: pnpm install',
    step('pnpm test', "!cancelled() && steps.install.outcome == 'success' && github.event_name == 'pull_request'"),
  ]), []);
});

test('allows readable inline explanations scoped to the named rule', () => {
  assert.deepEqual(fixture([lint, step('pnpm test # ci-guard-exception check-skipped: requires output from the preceding check')]), []);
  assert.equal(fixture([lint, step('pnpm test # ci-guard-exception check-skipped:')])[0].rule, 'check-skipped');
  assert.equal(fixture([lint, step('pnpm test # ci-guard-exception check-command: unrelated reason')])[0].rule, 'check-skipped');
  const detached = '      # ci-guard-exception check-skipped: detached\n' + step('pnpm test');
  assert.equal(fixture([lint, detached])[0].rule, 'check-skipped');
});

test('follows workspace filters, working directories and nested scripts with cycles', () => {
  const manifests = [
    { directory: '.', scripts: { check: 'pnpm run again', again: 'pnpm check && echo ready; pnpm --filter lib... test' } },
    { directory: 'packages/lib', name: 'lib', dependencies: { helper: 'workspace:*' }, scripts: { test: 'vitest run --bail' } },
    { directory: 'packages/helper', name: 'helper', scripts: { test: 'pnpm lint && pnpm typecheck' } },
    { directory: 'packages/other', name: 'other', scripts: { test: 'pnpm test --bail=1' } },
  ];
  const findings = inspectWorkflow(file, workflow([
    step('pnpm check', runAfterFailure, 'recursive scripts'),
    step('cd packages/helper && npm run test', runAfterFailure, 'directory'),
  ].join('\n')), manifests);
  assert.deepEqual(findings.map(finding => [finding.step, finding.reason.split(':')[0]]), [
    ['recursive scripts', 'packages/lib/package.json#test'],
    ['recursive scripts', 'packages/helper/package.json#test'],
    ['directory', 'packages/helper/package.json#test'],
  ]);
});

test('finds violations inside independent commands passed to the repo check runner', () => {
  const manifests = [{ directory: '.', scripts: { check: 'node scripts/run-checks.mjs "pnpm lint ::: vitest run --bail=1"' } }];
  const findings = inspectWorkflow(file, workflow(step('pnpm check')), manifests);
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /remove --bail/);
});

test('detects release commands called through package scripts', () => {
  const manifests = [{ directory: '.', scripts: { ship: 'git push' } }];
  const findings = inspectWorkflow(file, workflow([lint, step('npm run ship', 'always()')].join('\n')), manifests);
  assert.equal(findings[0].rule, 'release-after-failure');
});

test('the CLI aggregates violations across YAML files and exits nonzero', t => {
  const root = mkdtempSync(join(tmpdir(), 'ci-workflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  const first = join(root, file);
  const second = join(root, '.github/workflows/more.yaml');
  writeFileSync(first, workflow([lint, step('pnpm test')].join('\n')));
  writeFileSync(second, workflow(step('pnpm -r run verify'), '    strategy:\n      matrix: { os: [linux, macos] }\n'));
  const bin = fileURLToPath(new URL('../dist/bin/host-checks.js', import.meta.url));
  const run = () => spawnSync(process.execPath, [bin, 'ci-workflow'], { cwd: root, encoding: 'utf8' });
  const failed = run();
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /check\.yml \[job verify, step check\].*skipped/);
  assert.match(failed.stderr, /more\.yaml \[job verify, step check\].*--no-bail/);
  assert.match(failed.stderr, /more\.yaml \[job verify, step strategy\].*fail-fast/);
  writeFileSync(first, workflow([lint, step('pnpm test', runAfterFailure)].join('\n')));
  writeFileSync(second, workflow(step('pnpm -r --no-bail run verify'), '    strategy:\n      fail-fast: false\n      matrix: { os: [linux, macos] }\n'));
  const passed = run();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /CI workflow guard: ok/);
});

const aliased = run => `on: pull_request
x-steps: &steps
  - run: pnpm lint
  - name: check
    run: ${run}
    if: ${expression(runAfterFailure)}
jobs:
  verify:
    runs-on: ubuntu-latest
    steps: *steps
`;

test('an aliased step list with valid steps is clean', () => {
  assert.deepEqual(inspectWorkflow(file, aliased('pnpm test')), []);
});

test('an aliased step list is checked like an ordinary one', () => {
  assert.deepEqual(inspectWorkflow(file, aliased('pnpm test --bail')).map(({ job, step, rule }) => ({ job, step, rule })),
    [{ job: 'verify', step: 'check', rule: 'check-command' }]);
});

test('merged jobs and aliased steps keep their exception comments', () => {
  const source = `on: pull_request
x-check: &check
  name: check
  run: pnpm test --bail # ci-guard-exception check-command: wanted here
x-job: &base
  runs-on: ubuntu-latest
  steps:
    - *check
jobs:
  verify:
    <<: *base
`;
  assert.deepEqual(inspectWorkflow(file, source), []);
  assert.deepEqual(inspectWorkflow(file, source.replace(/ # ci-guard-exception.*/, '')).map(({ job, step, rule }) => ({ job, step, rule })),
    [{ job: 'verify', step: 'check', rule: 'check-command' }]);
});

for (const [name, steps, reason] of [
  ['an alias with no anchor', '*missing', 'Could not resolve a YAML alias: no anchor comes before it'],
  ['steps that are not a list', 'nope', 'Could not read steps: expected a list of step mappings'],
  ['a step that is not a mapping', '[null]', 'Could not read steps: expected a list of step mappings'],
]) {
  test(`reports ${name} naming the workflow and job`, () => {
    const findings = inspectWorkflow(file, `jobs:\n  verify:\n    steps: ${steps}\n`);
    assert.deepEqual(findings.map(({ file, job, reason }) => ({ file, job, reason })), [{ file, job: 'verify', reason }]);
  });
}

test('reports hidden failures even on marked setup steps', () => {
  const marker = ' # ci-guard-setup: prepares dependencies';
  const setup = step('bash scripts/bootstrap.sh' + marker);
  for (const source of [
    setup + '\n        continue-on-error: true',
    step('bash scripts/bootstrap.sh || true' + marker),
    step('bash scripts/bootstrap.sh || exit 0' + marker),
  ]) assert.deepEqual(fixture([source]).map(item => item.rule), ['check-command'], source);
  assert.deepEqual(fixture([setup + '\n        continue-on-error: false']), []);
  assert.deepEqual(fixture([step('bash scripts/bootstrap.sh || exit 1' + marker)]), []);
});

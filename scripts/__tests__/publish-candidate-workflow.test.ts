import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/publish.yml', import.meta.url), 'utf8');
const sha = '1234567890abcdef1234567890abcdef12345678';

function gate(candidateUrl: string) {
  const step = workflow.match(/^      - name: Require a successful release candidate\n        if: \$\{\{ !cancelled\(\) && inputs\.force != true \}\}\n        run: \|\n((?:^ {10}.*\n)+)/m);
  if (!step?.[1]) throw new Error('The release-candidate gate step is missing');
  const script = step[1].replace(/^ {10}/gm, '');
  return spawnSync('bash', ['-ec', `
    gh() {
      [[ "$*" == *"/actions/workflows/release-candidate.yml/runs"* &&
         "$*" == *"head_sha=$GITHUB_SHA"* && "$*" == *"status=success"* ]] || return 1
      printf '%s' "$CANDIDATE_URL"
    }
    ${script}
  `], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: 'test/jini', GITHUB_SHA: sha, CANDIDATE_URL: candidateUrl } });
}

it('requires a successful candidate for the selected commit without re-running nightly', () => {
  expect(workflow).not.toContain('uses: ./.github/workflows/nightly.yml');
  const upload = workflow.split('\n  publish:\n')[1]!;
  expect(upload).toContain('needs: [release-candidate, build, checks, prepare]');
  expect(upload).toContain('${{ !cancelled()');
  for (const job of ['release-candidate', 'build', 'prepare']) {
    expect(upload).toContain(`&& needs.${job}.result == 'success'`);
  }
  expect(upload).toContain("&& (needs.checks.result == 'success' || (inputs.force == true && needs.checks.result == 'skipped'))");
  expect(upload).not.toContain('continue-on-error');
  const missing = gate('');
  expect(missing.status).toBe(1);
  expect(missing.stdout).toContain(sha);
  const green = gate('https://github.com/test/jini/actions/runs/12');
  expect(green.status).toBe(0);
  expect(green.stdout).toContain('https://github.com/test/jini/actions/runs/12');
});

it('allows an explicit emergency dispatch to stage the available build output without packaging checks', () => {
  expect(workflow).toMatch(/workflow_dispatch:\n[\s\S]*?      force:\n        description: [^\n]+\n        type: boolean\n        required: false\n        default: false/);
  expect(workflow).toContain("checks:\n    needs: [build, prepare]\n    if: ${{ !cancelled() && inputs.force != true }}");
  expect(workflow).toMatch(/id: build\n        continue-on-error: \$\{\{ inputs\.force == true \}\}/);
  expect(workflow).toContain("steps.build.outcome == 'success' || (inputs.force == true && steps.build.outcome == 'failure')");
  expect(workflow).toContain("scripts/publish-pending.ts --stage ${{ inputs.force != true && '--stage-checks' || '' }}");
});

it('runs the final gate even after a skipped dependency and accepts only success', () => {
  const candidate = readFileSync(new URL('../../.github/workflows/release-candidate.yml', import.meta.url), 'utf8');
  const final = candidate.split('\n  release-candidate:\n')[1]!;
  expect(final).toContain('if: ${{ always() }}');
  expect(final).toContain('NEEDS: ${{ toJSON(needs) }}');
  const jobs = ['build', 'full-suites', 'contracts', 'packed-install', 'candidate-import'];
  expect(final).toContain(`needs: [${jobs.join(', ')}]`);
  const script = final.split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
  for (const result of ['success', 'skipped', 'cancelled', 'failure']) {
    const needs = Object.fromEntries(jobs.map(name => [name, { result: name === 'contracts' ? result : 'success' }]));
    const run = spawnSync('bash', ['-ec', script], { env: { ...process.env, NEEDS: JSON.stringify(needs) } });
    expect(run.status).toBe(result === 'success' ? 0 : 1);
  }
});

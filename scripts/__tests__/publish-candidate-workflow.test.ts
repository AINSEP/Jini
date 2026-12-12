import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/publish.yml', import.meta.url), 'utf8');
const sha = '1234567890abcdef1234567890abcdef12345678';

function gate(candidateUrl: string) {
  const step = workflow.match(/^      - name: Require a successful release candidate\n        run: \|\n((?:^ {10}.*\n)+)/m);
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
  const missing = gate('');
  expect(missing.status).toBe(1);
  expect(missing.stdout).toContain(sha);
  const green = gate('https://github.com/test/jini/actions/runs/12');
  expect(green.status).toBe(0);
  expect(green.stdout).toContain('https://github.com/test/jini/actions/runs/12');
});

it('checks the release filter before the first build and passes the same selection to publication', () => {
  const selection = workflow.indexOf('pnpm exec tsx scripts/publish-pending.ts --check-selection ${PACKAGES:+--only "$PACKAGES"}');
  expect(selection).toBeGreaterThan(workflow.indexOf('PACKAGES="${GITHUB_REF_NAME#*.only.}"'));
  expect(selection).toBeLessThan(workflow.indexOf('pnpm -r run build'));
  expect(workflow.indexOf('pnpm exec tsx scripts/publish-pending.ts ${PACKAGES:+--only "$PACKAGES"}'))
    .toBeGreaterThan(workflow.indexOf('pnpm -r run build'));
});

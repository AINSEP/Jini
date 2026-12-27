import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyCandidate, verifyCheckout } from '../verify-candidate.mjs';

const branch = 'merge-candidate/fixture';
const dir = mkdtempSync(join(tmpdir(), 'jini-promotion-'));
const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', input: '' }).trim();
let base, other, sha;

beforeAll(() => {
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('remote', 'add', 'origin', 'https://github.com/AINSEP/Jini.git');
  const tree = git('mktree');
  const commit = (name, ...parents) => git('commit-tree', tree, '-m', name, ...parents.flatMap(p => ['-p', p]));
  base = commit('base');
  other = commit('change', base);
  sha = commit('candidate', base, other);
  git('update-ref', 'HEAD', sha);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture() {
  const remote = { main: base, candidate: sha };
  const run = (...args) => args[0] === 'ls-remote'
    ? remote.main + '\trefs/heads/main\n' + remote.candidate + '\trefs/heads/' + branch
    : git(...args);
  const repository = { full_name: 'AINSEP/Jini' };
  const green = { status: 'completed', conclusion: 'success' };
  const item = (id, workflow) => ({
    id, run_attempt: 2, ...green, repository, head_repository: repository, event: 'workflow_dispatch',
    path: '.github/workflows/' + workflow, head_branch: branch, head_sha: sha, created_at: '2026-01-01T00:00:00Z',
  });
  const ci = item(3, 'ci.yml');
  const rc = item(4, 'release-candidate.yml');
  const job = (name, run_id) => ({ name, run_id, head_sha: sha, ...green });
  const step = { name: 'Verify candidate SHA and first parent', ...green };
  const ciJobs = [{ ...job('quality-gates', 3), steps: [step] }, job('packed-install', 3), job('metro-smoke', 3)];
  const rcJobs = ['release-candidate', 'full-suites / full-suites',
    ...[1, 2, 3, 4].map(i => 'full-suites / workspace tests (' + i + '/4)')].map(name => job(name, 4));
  const get = path => {
    if (path.includes('/workflows/ci.yml/runs?')) return { total_count: 2, workflow_runs: [item(1, 'ci.yml'), ci] };
    if (path.includes('/workflows/release-candidate.yml/runs?')) return { total_count: 1, workflow_runs: [rc] };
    const match = path.match(/\/runs\/([34])\/attempts\/2\/jobs\?/);
    if (!match) throw new Error('Unexpected API request ' + path);
    const jobs = match[1] === '3' ? ciJobs : rcJobs;
    return { jobs, total_count: jobs.length };
  };
  return { run, get, ci, rc, step, ciJobs, rcJobs, remote };
}

describe('exact candidate promotion', () => {
  it('requires the candidate ref only for manual candidate CI, before any install', () => {
    const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const first = workflow.indexOf('- name: Verify candidate SHA and first parent');
    const step = workflow.slice(first, workflow.indexOf('uses: pnpm/action-setup'));
    expect(step).toContain("if: ${{ !cancelled() && steps.checkout.outcome == 'success' && (github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/heads/merge-candidate/')) }}");
    expect(step).toContain('CANDIDATE_BASE: ${{ inputs.base }}');
    expect(step).toContain('node scripts/verify-candidate.mjs --checkout');
    const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/' + branch, GITHUB_SHA: sha, CANDIDATE_BASE: base };
    verifyCheckout(env, git);
    for (const value of ['', base.slice(0, 9), 'main', other]) {
      expect(() => verifyCheckout({ ...env, CANDIDATE_BASE: value }, git)).toThrow();
    }
    expect(() => verifyCheckout({ ...env, GITHUB_SHA: other }, git)).toThrow();
    expect(() => verifyCheckout({ ...env, GITHUB_REF: 'refs/tags/' + branch }, git)).toThrow();
  });

  it('uses both complete attempts and rechecks live refs', () => {
    expect(verifyCandidate({ branch, sha }, fixture()).evidence).toEqual([
      { workflow: 'ci.yml', id: 3, attempt: 2 }, { workflow: 'release-candidate.yml', id: 4, attempt: 2 },
    ]);
  });

  it('rejects a non-merge, a changed candidate, and main on the second parent', () => {
    expect(() => verifyCandidate({ branch, sha: other }, fixture())).toThrow(/two-parent/);
    const ports = fixture();
    ports.remote.candidate = other;
    expect(() => verifyCandidate({ branch, sha }, ports)).toThrow(/candidate moved/);
    ports.remote.candidate = sha;
    ports.remote.main = other;
    expect(() => verifyCandidate({ branch, sha }, ports)).toThrow(/main moved/);
  });

  it.each(['event', 'head_sha', 'head_branch', 'path', 'status', 'conclusion'])('rejects wrong newest %s despite a green earlier run', key => {
    const f = fixture();
    f.ci[key] = 'invalid';
    expect(() => verifyCandidate({ branch, sha }, f)).toThrow();
  });

  it('rejects mismatched repository, a skipped validation step, missing shards and skipped packaging', () => {
    for (const change of [f => { f.ci.repository.full_name = 'other/Jini'; }, f => { f.step.conclusion = 'skipped'; },
      f => { f.ciJobs[0].steps = []; }, f => f.rcJobs.pop(), f => { f.rcJobs[0].conclusion = 'skipped'; }]) {
      const f = fixture();
      change(f);
      expect(() => verifyCandidate({ branch, sha }, f)).toThrow();
    }
  });

  it('rejects incomplete pages or a main change during API checks', () => {
    const f = fixture();
    const get = path => ({ ...f.get(path), total_count: 101 });
    expect(() => verifyCandidate({ branch, sha }, { ...f, get })).toThrow(/truncated/);
    const move = path => { f.remote.main = other; return f.get(path); };
    expect(() => verifyCandidate({ branch, sha }, { ...f, get: move })).toThrow(/main moved/);
  });
});

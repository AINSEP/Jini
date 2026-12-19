/** Read-only coordinator check. No settings changes, pushes or registry writes. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const validation = 'Verify candidate SHA and first parent';
const gates = {
  'ci.yml': ['quality-gates', 'packed-install', 'metro-smoke'],
  'release-candidate.yml': ['release-candidate', 'full-suites / full-suites',
    ...[1, 2, 3, 4].map(i => `full-suites / workspace tests (${i}/4)`)],
};

function command(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }).trim();
}
const git = (...args) => command('git', ['--no-replace-objects', ...args]);
const api = path => JSON.parse(command('gh', ['api', '--hostname', 'github.com', path]));

export function firstParent(sha, run = git) {
  assert.match(sha, SHA);
  const parents = run('show', '-s', '--format=%P', sha).split(' ');
  assert.equal(parents.length, 2, 'Expected a two-parent merge');
  for (const parent of parents) assert.match(parent, SHA);
  assert.notEqual(parents[0], parents[1]);
  return parents[0];
}

export function verifyCheckout(env, run = git) {
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.match(env.GITHUB_REF, /^refs\/heads\/merge-candidate\/.+/);
  assert.equal(run('rev-parse', 'HEAD'), env.GITHUB_SHA);
  assert.equal(firstParent(env.GITHUB_SHA, run), env.CANDIDATE_BASE, 'base must equal the exact first parent');
}

function checkRemote({ repo, branch, sha, base }, run) {
  const ref = 'refs/heads/' + branch;
  run('check-ref-format', ref);
  for (const args of [[], ['--push']]) {
    const url = run('remote', 'get-url', '--all', ...args, 'origin');
    const slug = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url)?.[1];
    assert.equal(slug?.toLowerCase(), repo.toLowerCase(), 'origin must match the release repository');
  }
  const lines = run('ls-remote', '--refs', 'origin', 'refs/heads/main', ref).split('\n');
  assert.equal(lines.length, 2, 'Both remote refs must exist');
  assert.ok(lines.includes(sha + '\t' + ref), 'Remote candidate moved');
  assert.ok(lines.includes(base + '\trefs/heads/main'), 'Remote main moved');
}

// Reject truncated pages instead of certifying a run from an incomplete view.
function rows(response, field) {
  const list = response[field];
  assert.ok(Array.isArray(list) && list.length === response.total_count && list.length > 0, 'Missing or truncated evidence');
  return list;
}

function newest({ repo, branch, sha }, workflow, get) {
  const query = new URLSearchParams({ branch, head_sha: sha, event: 'workflow_dispatch', per_page: '100' });
  const result = get(`repos/${repo}/actions/workflows/${workflow}/runs?${query}`);
  const runs = rows(result, 'workflow_runs');
  for (const run of runs) {
    assert.equal(run.repository.full_name.toLowerCase(), repo.toLowerCase());
    assert.equal(run.head_repository.full_name.toLowerCase(), repo.toLowerCase());
    assert.equal(run.path, '.github/workflows/' + workflow);
    assert.equal(run.head_sha, sha);
    assert.equal(run.head_branch, branch);
    assert.equal(run.event, 'workflow_dispatch');
    assert.ok(Number.isSafeInteger(run.id) && run.id > 0 && Number.isFinite(Date.parse(run.created_at)));
    assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  }
  return runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0];
}

function requireGreen(row) {
  assert.equal(row.status, 'completed', row.name ?? 'Workflow unfinished');
  assert.equal(row.conclusion, 'success', row.name ?? 'Workflow unsuccessful');
}

function checkJobs(input, workflow, run, get) {
  const path = `repos/${input.repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  const jobs = rows(get(path), 'jobs');
  for (const job of jobs) {
    assert.equal(job.run_id, run.id);
    assert.equal(job.head_sha, input.sha);
    assert.equal(job.status, 'completed');
    if (workflow === 'ci.yml' && ['secrets-report', 'semgrep', 'sonar-cloud'].includes(job.name) && job.conclusion === 'skipped') continue;
    requireGreen(job);
  }
  for (const name of gates[workflow]) {
    const matches = jobs.filter(job => job.name === name);
    assert.equal(matches.length, 1, 'Missing or duplicate gate: ' + name);
    if (name === 'quality-gates') {
      const steps = matches[0].steps.filter(step => step.name === validation);
      assert.equal(steps.length, 1, 'No unique candidate validation step');
      requireGreen(steps[0]);
    }
  }
}

export function verifyCandidate({ branch, sha, repo = 'AINSEP/Jini' }, { run = git, get = api } = {}) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(branch, /^merge-candidate\/.+/);
  const input = { repo, branch, sha, base: firstParent(sha, run) };
  checkRemote(input, run);
  const evidence = [];
  for (const workflow of Object.keys(gates)) {
    const latest = newest(input, workflow, get);
    requireGreen(latest);
    checkJobs(input, workflow, latest, get);
    evidence.push({ workflow, id: latest.id, attempt: latest.run_attempt });
  }
  for (const receipt of evidence) {
    const now = newest(input, receipt.workflow, get);
    requireGreen(now);
    assert.equal(now.id, receipt.id);
    assert.equal(now.run_attempt, receipt.attempt);
  }
  checkRemote(input, run);
  return { ...input, evidence };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--checkout') verifyCheckout(process.env);
  else {
    assert.equal(args.length, 2, 'Usage: node scripts/verify-candidate.mjs merge-candidate/<name> <full SHA>');
    console.log(JSON.stringify(verifyCandidate({ branch: args[0], sha: args[1] })));
  }
}

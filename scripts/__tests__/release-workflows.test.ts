import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function releaseFile(path: string): string {
  return readFileSync(new URL(`../../.github/${path}`, import.meta.url), 'utf8');
}

it('restores one checksum-verified archive for both guards and publication', () => {
  const publish = releaseFile('workflows/publish.yml');
  expect(publish.match(/uses: \.\/\.github\/actions\/restore-release-archives\n/g)).toHaveLength(2);
  expect(publish).toContain("(matrix.check == 'packed-install' || matrix.check == 'packed-plugins')");
  // The plugin content tests import compiled output, so no check may skip restoring the build.
  expect(publish).not.toContain("matrix.check != 'content'");
  const action = releaseFile('actions/restore-release-archives/action.yml');
  const script = action.split('run: |\n')[1]!;
  const scratch = mkdtempSync(join(tmpdir(), 'release-artifact-test-'));
  try {
    mkdirSync(join(scratch, 'archives'));
    writeFileSync(join(scratch, 'archives/fixture.tgz'), 'checked archive');
    expect(spawnSync('tar', ['-cf', 'release.tar', 'archives'], { cwd: scratch }).status).toBe(0);
    const file = join(scratch, 'release.tar');
    const checksum = createHash('sha256').update(readFileSync(file)).digest('hex');
    const restore = () => spawnSync('bash', ['-ec', script], { cwd: scratch, env: { ...process.env, CHECKSUM: checksum } });
    expect(restore().status).toBe(1);
    rmSync(join(scratch, 'archives'), { recursive: true });
    expect(restore().status).toBe(0);
    writeFileSync(join(scratch, 'archives/fixture.tgz'), 'changed archive');
    expect(spawnSync('tar', ['-cf', 'release.tar', 'archives'], { cwd: scratch }).status).toBe(0);
    rmSync(join(scratch, 'archives'), { recursive: true });
    expect(restore().status).toBe(1);
    expect(() => readFileSync(join(scratch, 'archives/fixture.tgz'))).toThrow('ENOENT');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it('generates the catalog after the workspace build and before saving the candidate artifact', () => {
  const build = releaseFile('workflows/workspace-build.yml');
  expect(build).toMatch(/pnpm -r --no-bail run build[\s\S]*pnpm --filter @jini-ai\/plugin-catalog run generate[\s\S]*uses: \.\/\.github\/actions\/save-build/);
  const candidate = releaseFile('workflows/release-candidate.yml');
  expect(candidate).toMatch(/uses: \.\/\.github\/workflows\/workspace-build\.yml/);
  expect(candidate).toMatch(/packed-install:\n    needs: build[\s\S]*?uses: \.\/\.github\/actions\/restore-build[\s\S]*?run: pnpm check:packed-install/);
  expect(candidate).toContain('pnpm --filter @jini-ai/plugin-catalog run test');
});

it('checks packed plugins after the CI build and before standalone installation', () => {
  const workflow = releaseFile('workflows/ci.yml');
  const job = workflow.split('\n  packed-install:\n')[1]?.split('\n  metro-smoke:\n')[0];
  expect(job).toContain("(github.event_name != 'pull_request' || github.event.pull_request.draft == false)");
  expect(job).toMatch(/uses: \.\/\.github\/actions\/restore-or-build[\s\S]*run: pnpm guard:plugins:packed[\s\S]*run: pnpm check:packed-install/);
  expect(workflow.split('\n  metro-smoke:\n')[1]).toContain("if: ${{ !cancelled() && github.event_name != 'pull_request' }}");
});

it('tries a pull request install at the next release version', () => {
  const job = releaseFile('workflows/ci.yml').split('\n  packed-install:\n')[1]!.split('\n  metro-smoke:\n')[0];
  expect(job).toMatch(/restore-or-build[\s\S]*github\.event_name == 'pull_request' \}\}\n +run: node --import tsx scripts\/release-prep\.ts --trial[\s\S]*run: pnpm check:packed-install/);
});

it('fails Nightly on a new advisory and only reports it on a release candidate', () => {
  const suites = releaseFile('workflows/nightly-suites.yml');
  expect(suites).toContain("MODE: ${{ github.workflow != 'Nightly' && '--report-only' || '' }}");
  expect(suites).toContain('findings-ratchet.mjs audit "$RUNNER_TEMP/audit.json" $MODE');
});

it('checks repository scripts against the build of an affected ready pull request', () => {
  const workflow = releaseFile('workflows/ci.yml');
  const job = workflow.split('\n  quality-gates:\n')[1]?.split('\n  jsdom-compatibility:\n')[0];
  expect(workflow).toContain('ready_for_review');
  expect(job).toContain('github.event.pull_request.draft == false');
  expect(job).toContain("github.event_name == 'pull_request' && steps.workspace_build.outcome == 'success'");
  expect(job).toMatch(/id: workspace_build\n[^\n]*\n +uses: \.\/\.github\/actions\/restore-or-build[\s\S]*pnpm test:scripts\n/);
  // A shared build that saved nothing must still build here.
  expect(releaseFile('actions/restore-or-build/action.yml')).toMatch(/if: inputs\.checksum == ''[\s\S]*pnpm -r --no-bail run build/);
});

function actionScripts(name: string): string[] {
  return releaseFile(`actions/${name}/action.yml`).split('run: |\n').slice(1).map(script => script.split(/^    - /m)[0]!);
}

it('requires core output unless force is explicit and always verifies build artifacts', () => {
  const publish = releaseFile('workflows/publish.yml');
  const coreRequirements = [...publish.matchAll(/require-core-output: (.*)$/gm)].map(([, value]) => value);
  expect(coreRequirements).toEqual(Array(3).fill('${{ inputs.force != true }}'));
  const scratch = mkdtempSync(join(tmpdir(), 'release-build-test-'));
  try {
    const git = (args: string[]) => spawnSync('git', args, { cwd: scratch, encoding: 'utf8' });
    expect(git(['init']).status).toBe(0);
    expect(git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'fixture']).status).toBe(0);
    const sha = git(['rev-parse', 'HEAD']).stdout.trim();
    const output = join(scratch, 'output');
    const run = (name: string, required: string, overrides: Record<string, string> = {}) => spawnSync(
      'bash', ['-ec', actionScripts(name).at(-1)!], { cwd: scratch, env: {
        ...process.env, GITHUB_SHA: sha, GITHUB_OUTPUT: output, RUNNER_TEMP: scratch, REQUIRE_CORE_OUTPUT: required, ...overrides,
      } },
    );
    expect(run('save-build', 'true').status).toBe(1);
    expect(run('save-build', 'false', { GITHUB_SHA: 'wrong' }).status).toBe(1);
    expect(run('save-build', 'false').status).toBe(0);
    const CHECKSUM = readFileSync(output, 'utf8').trim().split('=')[1]!;
    expect(run('restore-build', 'true', { CHECKSUM }).status).toBe(1);
    expect(run('restore-build', 'false', { CHECKSUM }).status).toBe(0);
    expect(run('restore-build', 'false', { CHECKSUM: '0'.repeat(64) }).status).toBe(1);
    expect(run('restore-build', 'false', { CHECKSUM, GITHUB_SHA: 'wrong' }).status).toBe(1);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it('disables dependency lifecycle scripts only in the credentialed upload job', () => {
  const [beforeUpload, upload] = releaseFile('workflows/publish.yml').split('\n  publish:\n');
  expect(beforeUpload).not.toContain("ignore-scripts: 'true'");
  expect(upload).toContain("ignore-scripts: 'true'");
  expect(upload).toContain('npm install -g npm@11 --ignore-scripts');
  const install = actionScripts('restore-build')[0]!;
  const args = (ignore: string) => spawnSync('bash', ['-ec', `pnpm() { printf '%s\\n' "$@"; }\n${install}`],
    { encoding: 'utf8', env: { ...process.env, IGNORE_SCRIPTS: ignore } }).stdout.trim().split('\n');
  expect(args('true')).toEqual(['install', '--frozen-lockfile', '--ignore-scripts']);
  expect(args('false')).toEqual(['install', '--frozen-lockfile']);
});

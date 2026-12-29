import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyAllowlist } from '../allowlist.js';
import { check } from '../check.js';
import { checkAll } from '../check-all.js';
import { manifestFindings, sourceFinding } from '../findings.js';
import { hook } from '../hook.js';
import { createCapabilityMatcher, loadCapabilities } from '../index.js';
import { appSources, auditSources } from './audit-cases.js';

const matcher = createCapabilityMatcher(loadCapabilities());
const guide = 'If the capability is missing, ask the Jini steward to register a gap and approve it with the jini-gap-approved PR label.';
const GAP = { reason: 'Needs write support', jiniGap: 'https://github.com/AINSEP/Jini/issues/123', expires: '2027-01-01' };
let root: string;

function write(path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(message: string): string {
  git('add', '.');
  git('-c', 'user.name=Guard Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message);
  return git('rev-parse', 'HEAD');
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'jini-first-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('audit calibration', () => {
  it.each(auditSources)('flags %s in CI and a new-file hook', (_name, path, content, entryPoint) => {
    const findings = sourceFinding(path, content, matcher);
    expect(findings.map(finding => [finding.path, finding.entryPoint])).toEqual([[path, entryPoint]]);
    const [finding] = findings;
    expect(finding?.importLine).toContain(`'${entryPoint}'`);
    expect(finding?.message).toContain(guide);
    expect(hook({ tool_name: 'Write', tool_input: { file_path: path, content } }, root, matcher)).toEqual(findings);
  });

  it.each(appSources)('allows %s', (_name, path, content) => {
    expect(sourceFinding(path, content, matcher)).toEqual([]);
    expect(hook({ tool_name: 'Write', tool_input: { file_path: path, content } }, root, matcher)).toEqual([]);
  });
});

describe('dependency and transport checks', () => {
  it.each([
    ['papaparse', '@jini-ai/file-processor'],
    ['exceljs', '@jini-ai/file-processor/read/xlsx'],
    ['pdf-lib', '@jini-ai/file-processor/write/pdf'],
    ['mammoth', '@jini-ai/file-processor/read/docx'],
    ['docx', '@jini-ai/file-processor/write/docx'],
    ['pptxgenjs', '@jini-ai/file-processor/write/pptx'],
    ['unpdf', '@jini-ai/file-processor/read/pdf'],
    ['recharts', '@jini-ai/agent-plugins/charts-recharts'],
    ['echarts', '@jini-ai/agent-plugins/charts-echarts'],
  ])('routes newly added %s to the owning entry', (dependency, entry) => {
    expect(matcher.dependency(dependency)?.entryPoint).toBe(entry);
  });

  it('checks new aliases and ignores dependency upgrades or moves between sections', () => {
    const before = '{"devDependencies":{"papaparse":"^5.0.0"}}';
    const after = '{"dependencies":{"papaparse":"^5.7.1","xlsx":"npm:exceljs@^4"}}';
    expect(manifestFindings('package.json', before, after, matcher).map(finding => [finding.rule, finding.entryPoint]))
      .toEqual([['dependency', '@jini-ai/file-processor/read/xlsx']]);
  });

  it('distinguishes an arbitrary stdio server from a Jini MCP entry', () => {
    const source = "process.stdin.on('data', () => process.stdout.write(JSON.stringify({jsonrpc: '2.0'})));";
    expect(sourceFinding('plugins/server.ts', source, matcher).map(finding => finding.rule)).toEqual(['stdio-jsonrpc']);
    expect(sourceFinding('plugins/rpc.mts', "import { createMcpToolServer } from '@jini-ai/mcp'; createMcpToolServer({});", matcher)).toEqual([]);
  });

  it('allows a new app adapter that imports the suggested named capability', () => {
    expect(sourceFinding('src/use-push-to-talk.ts', "import { usePushToTalk as capture } from '@jini-ai/voice/react'; export { capture };", matcher)).toEqual([]);
  });

  it('returns at most five ranked results and includes the push-to-talk import', () => {
    const results = matcher.search('push to talk microphone');
    expect(results).toHaveLength(5);
    expect(results[0]?.importLine).toBe("import { usePushToTalk } from '@jini-ai/voice/react';");
  });
});

describe('pull request and hook inputs', () => {
  it('keeps paths relative to the project below an empty Git marker', () => {
    mkdirSync(join(root, '.git'));
    const project = join(root, 'application');
    mkdirSync(project);
    const findings = hook({ tool_name: 'Bash', tool_input: { command: 'pnpm add papaparse' } }, project, matcher);
    expect(findings.map(finding => [finding.path, finding.entryPoint]))
      .toEqual([['package.json', '@jini-ai/file-processor']]);
  });

  it('uses the Git merge base and reports new files and dependencies only', () => {
    git('init', '-b', 'main');
    write('package.json', '{"devDependencies":{"recharts":"1"}}');
    write('src/existing.ts', 'export const work = 1;');
    const initial = commit('initial');
    git('checkout', '-b', 'feature', initial);
    write('package.json', '{"dependencies":{"recharts":"2","papaparse":"1"}}');
    write('src/existing.ts', 'export function usePushToTalk() {}');
    write('src/use-push-to-talk.ts', 'export function usePushToTalk() {}');
    write('tests/use-push-to-talk.ts', 'export function usePushToTalk() {}');
    commit('feature');
    git('checkout', 'main');
    write('product.ts', 'export const product = 1;');
    const target = commit('divergent target');
    git('checkout', 'feature');
    expect(check(root, target, matcher).map(finding => [finding.path, finding.rule])).toEqual([
      ['package.json', 'dependency'], ['src/use-push-to-talk.ts', 'capability'],
    ]);
  });

  it.each([
    'npm add papaparse@5',
    'pnpm --filter web add -D papaparse',
    'yarn add "csv@npm:papaparse@5"',
    'echo ready && npm add papaparse',
  ])('checks Bash %s', command => {
    const findings = hook({ tool_name: 'Bash', tool_input: { command } }, root, matcher);
    expect(findings.map(finding => [finding.path, finding.entryPoint])).toEqual([['package.json', '@jini-ai/file-processor']]);
  });

  it('ignores shell text that is an argument to another command', () => {
    expect(hook({ tool_name: 'Bash', tool_input: { command: 'echo "npm add papaparse"' } }, root, matcher)).toEqual([]);
  });

  it('warns before a new file with a matching export and allows the write', () => {
    const payload = { tool_name: 'Write', tool_input: {
      file_path: 'src/capture.ts', content: 'export function usePushToTalk() {}',
    } };
    const output = execFileSync(process.execPath, [
      '--import', createRequire(import.meta.url).resolve('tsx'), new URL('../cli.ts', import.meta.url).pathname, 'hook', '--warn',
    ], { cwd: root, encoding: 'utf8', input: JSON.stringify(payload) });
    const warning = JSON.parse(output).hookSpecificOutput;
    expect(warning).toEqual({
      hookEventName: 'PreToolUse',
      additionalContext: expect.stringContaining("import { usePushToTalk } from '@jini-ai/voice/react'"),
    });
    write('src/capture.ts', '');
    expect(hook(payload, root, matcher)).toEqual([]);
  });

  it.each(['Edit', 'MultiEdit', 'MultiWrite', 'NotebookEdit'])('checks %s new files and exempts existing files', tool => {
    const path = tool === 'NotebookEdit' ? 'use-push-to-talk.ipynb' : 'use-push-to-talk.ts';
    const input = tool === 'MultiWrite' ? { writes: [{ file_path: path }] } : { file_path: path, notebook_path: path };
    expect(hook({ tool_name: tool, tool_input: input }, root, matcher).map(finding => finding.path)).toEqual([path]);
    write(path, '');
    expect(hook({ tool_name: tool, tool_input: input }, root, matcher)).toEqual([]);
  });
});

describe('allowlist', () => {
  it('allows a valid directory or file and fails expired entries even without overlap', () => {
    const path = 'src/jini-first.allow.json';
    write(path, JSON.stringify([{ ...GAP, path: 'src' }, { ...GAP, path: 'obsolete.ts', expires: '2026-01-01' }]));
    const findings = sourceFinding('src/use-push-to-talk.ts', '', matcher);
    expect(applyAllowlist(join(root, path), findings, '2027-01-01')).toEqual([{
      path: 'jini-first.allow.json', rule: 'allowlist', message: 'jini-first.allow.json: obsolete.ts expired on 2026-01-01',
    }]);
  });

  it('rejects invalid dates and missing gap links without suppressing findings', () => {
    const path = 'jini-first.allow.json';
    write(path, JSON.stringify([{ path: 'src', reason: 'gap', expires: '2027-02-31', jiniGap: '' }]));
    const findings = sourceFinding('src/use-push-to-talk.ts', '', matcher);
    expect(applyAllowlist(join(root, path), findings, '2026-12-19').map(finding => finding.rule)).toEqual(['allowlist', 'capability']);
  });
});

describe('whole-tree check', () => {
  const [, copyPath, copyContent, copyEntry] = auditSources[0]!;

  beforeEach(() => { git('init', '-b', 'main'); });

  it('reports every match already committed, not only the first', () => {
    write('package.json', '{"dependencies":{"papaparse":"^5.0.0","exceljs":"^4.0.0"}}');
    write(copyPath, copyContent);
    write(`second/${copyPath}`, copyContent);
    write('plugins/server.ts', "process.stdin.on('data', () => process.stdout.write(JSON.stringify({jsonrpc: '2.0'})));");
    commit('copies that predate the guard');
    const findings = checkAll(root, matcher);
    expect(findings.filter(item => item.rule === 'dependency')).toHaveLength(2);
    expect(findings.filter(item => item.entryPoint === copyEntry).map(item => item.path))
      .toEqual(expect.arrayContaining([copyPath, `second/${copyPath}`]));
    expect(findings.map(item => item.rule)).toContain('stdio-jsonrpc');
    // The pull request check sees nothing here, which is the gap this closes.
    expect(check(root, 'HEAD', matcher)).toEqual([]);
  });

  it('exempts test files, symlinks and untracked files, and reports an unreadable manifest', () => {
    write(`__tests__/${copyPath}`, copyContent);
    write('package.json', '{');
    write('README.md', 'fixture');
    symlinkSync(join(root, `__tests__/${copyPath}`), join(root, 'linked.ts'));
    commit('fixtures');
    write('untracked.ts', copyContent);
    expect(checkAll(root, matcher).map(item => [item.path, item.rule])).toEqual([['package.json', 'dependency']]);
  });

  it('honours valid allowlist entries and reports entries without a reason', () => {
    write(copyPath, copyContent);
    write('jini-first.allow.json', JSON.stringify([{ path: copyPath, ...GAP, expires: '2999-01-01' }]));
    commit('allowed copy');
    expect(checkAll(root, matcher)).toEqual([]);
    write('jini-first.allow.json', JSON.stringify([{ path: copyPath, ...GAP, reason: '', expires: '2999-01-01' }]));
    const rules = checkAll(root, matcher).map(item => item.rule);
    expect(rules).toContain('allowlist');
    expect(rules).toContain('capability');
  });

  it('runs from the command line and refuses a base ref with --all', () => {
    write(copyPath, copyContent);
    commit('copy');
    const tsx = createRequire(import.meta.url).resolve('tsx');
    const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
    const run = (...args: string[]) => spawnSync(process.execPath, ['--import', tsx, cli, ...args], { cwd: root, encoding: 'utf8' });
    const all = run('check', '--all', '--json');
    expect(all.status).toBe(1);
    expect((JSON.parse(all.stdout) as { path: string }[]).map(item => item.path)).toContain(copyPath);
    const mixed = run('check', '--all', '--base', 'main');
    expect(mixed.status).toBe(1);
    expect(mixed.stderr).toContain('takes no base ref');
  });
});

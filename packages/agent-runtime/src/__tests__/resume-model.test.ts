/** @file Which model a resumed session launches on, through the port a host uses. The index and transcript
 * fixtures keep the columns and keys that Codex 0.177.3 and Claude Code 2.1.346 write. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ResumedModelUnknownError, RuntimeSelectionError, type ModelDiscoveryContext } from '@jini-ai/core/contracts/agents';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoveryContext, offlineDiscoveryDeps } from '../defs/__tests__/discovery-fakes.js';
import { readClaudeSessionModel } from '../defs/claude/session-model.js';
import { readCodexSessionModel } from '../defs/codex/session-model.js';
import { offlineSnapshot, resolveModelForLaunch, type ModelDiscoveryDefinition } from '../model-discovery.js';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';
import { createAgentRuntimeState } from '../runtime-state.js';

const sessionId = '019642f1-c500-7000-8000-000000000001';
const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'resume-model-'));
  made.push(dir);
  return dir;
}

/** `listed` is what the CLI's model command prints; without it the command fails, as for a CLI that lists none. */
function launcher(agentId: string, { listed, codexSessionStoreDir, reportError }: { listed?: string; codexSessionStoreDir?: string; reportError?: () => boolean } = {}) {
  const state = createAgentRuntimeState({});
  const offline = { ...offlineDiscoveryDeps(), ...(reportError ? { observability: { ...createNoopObservabilityPort({}), reportError } } : {}) };
  state.discoveryDeps = listed === undefined ? offline
    : { ...offline, process: { run: async () => ({ stdout: listed, stderr: '' }) } };
  const port = createAgentRuntimeBindings({ runtime: createNativeAgentRuntime({ env: {} }, { state }) }, codexSessionStoreDir ? { codexSessionStoreDir } : {});
  const def = port.defs.get({ id: agentId })!;
  return (context: Partial<ModelDiscoveryContext>, options: { allowCliDefault?: boolean; catalogSelection?: 'prefer-listed' | 'require-listed' } = { allowCliDefault: true }) =>
    port.models.resolveForLaunch({ def, context: { ...discoveryContext, ...context } }, options);
}

/** A definition whose only list is the one it ships. `failed` is set where a check of the CLI came first. */
function declared({ models, supportsCustomModel, failed = false }: { models: readonly string[]; supportsCustomModel?: boolean; failed?: boolean }) {
  const deps = offlineDiscoveryDeps();
  const fallbackModels = models.map(id => ({ id, label: id }));
  const probe = { discoverModels: async () => offlineSnapshot({ fingerprint: 'static', now: 0, fallback: fallbackModels },
    { issue: { code: 'timeout', message: 'Timed out' } }) };
  const def: ModelDiscoveryDefinition = { id: 'static', fallbackModels, ...(supportsCustomModel === undefined ? {} : { supportsCustomModel }), ...(failed ? probe : {}) };
  return { launch: (context: Partial<ModelDiscoveryContext>) => resolveModelForLaunch({ def, context: { ...discoveryContext, ...context }, deps }, { allowCliDefault: true }) };
}

function writeIndex(dir: string, { version = 5, model, id = sessionId }: { version?: number; model: string | null; id?: string }): void {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, `state_${version}.sqlite`));
  db.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, model_provider TEXT NOT NULL, model TEXT)');
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(id, '/rollout.jsonl', 'openai', model);
  db.close();
}

describe.each(['codex', 'claude'])('%s sessions when the CLI lists no models', agentId => {
  const resume = { resumeSessionId: sessionId, env: { HOME: '/nowhere' } };

  it.each([
    { resumedModelId: 'default' }, { resumedModelId: 'default', resumedModelWasDefault: true }, { resumedModelWasDefault: true },
  ])('resumes on the CLI default when the host says it started there: %o', async saved => {
    const launch = launcher(agentId);
    const started = await launch({});
    expect(started).toMatchObject({ model: 'default', resolution: { status: 'unresolved' } });
    expect(await launch({ ...resume, ...saved })).toMatchObject({ model: 'default', resolution: { status: 'unresolved' } });
  });

  it('keeps a saved model, whether or not it was an automatic choice', async () => {
    const launch = launcher(agentId);
    for (const wasDefault of [{}, { resumedModelWasDefault: true }]) {
      expect(await launch({ ...resume, resumedModelId: 'vendor-model-9', ...wasDefault })).toMatchObject({ model: 'vendor-model-9', resolution: { status: 'resolved' } });
    }
  });

  it('refuses with a stable code when nothing says which model it ran on', async () => {
    const refusal = launcher(agentId)(resume);
    await expect(refusal).rejects.toBeInstanceOf(ResumedModelUnknownError);
    await expect(refusal).rejects.toBeInstanceOf(RuntimeSelectionError);
    await expect(refusal).rejects.toMatchObject({ code: 'AGENT_RESUMED_MODEL_UNKNOWN', message: 'Resumed session model metadata is required.' });
  });
});

describe('Codex sessions when the CLI lists models', () => {
  const listed = JSON.stringify({ models: [{ slug: 'gpt-listed' }, { slug: 'gpt-other' }] });
  const resume = { resumeSessionId: sessionId, env: { HOME: '/nowhere' } };

  it('keeps a specific model the list no longer names, under any matching policy for picks', async () => {
    const launch = launcher('codex', { listed });
    for (const options of [{}, { catalogSelection: 'prefer-listed' as const }]) {
      expect((await launch({ ...resume, resumedModelId: 'gpt-retired' }, options)).model).toBe('gpt-retired');
    }
    expect((await launch({ ...resume, resumedModelId: 'gpt-other' })).model).toBe('gpt-other');
  });

  it('chooses again for an automatic choice the list no longer names, and keeps one it does', async () => {
    const launch = launcher('codex', { listed });
    expect((await launch({ ...resume, resumedModelId: 'gpt-other', resumedModelWasDefault: true })).model).toBe('gpt-other');
    expect((await launch({ ...resume, resumedModelId: 'gpt-retired', resumedModelWasDefault: true })).model).toBe('default');
  });

  it('keeps an automatic choice that only a static list does not name', async () => {
    const { launch } = declared({ models: ['static-new'] });
    expect((await launch({ ...resume, resumedModelId: 'static-old', resumedModelWasDefault: true })).model).toBe('static-old');
    expect((await launch({ ...resume, resumedModelId: 'static-new', resumedModelWasDefault: true })).model).toBe('static-new');
  });

  it('chooses again where the definition declares its whole list, unless that list stands in for a failed check', async () => {
    const saved = { ...resume, resumedModelId: 'static-old', resumedModelWasDefault: true };
    expect((await declared({ models: ['static-new'], supportsCustomModel: false }).launch(saved)).model).toBe('static-new');
    expect((await declared({ models: ['static-new'], supportsCustomModel: false, failed: true }).launch(saved)).model).toBe('static-old');
  });

  it('refuses the CLI default on resume where a new session may not use it either', async () => {
    const launch = launcher('codex', { listed });
    await expect(launch({}, { allowCliDefault: false })).rejects.toThrow('pick a concrete model');
    await expect(launch({ ...resume, resumedModelId: 'default' }, { allowCliDefault: false })).rejects.toThrow('pick a concrete model');
  });

  it('prefers an explicit pick over the saved model', async () => {
    expect((await launcher('codex', { listed })({ ...resume, model: 'gpt-listed', resumedModelId: 'gpt-other' })).model).toBe('gpt-listed');
  });
});

describe('sessions the host saved no model for', () => {
  it('resumes a Codex session on the model in the app-owned index', async () => {
    const codexSessionStoreDir = scratch();
    writeIndex(join(codexSessionStoreDir, 'sqlite'), { model: 'gpt-recorded' });
    expect((await launcher('codex', { codexSessionStoreDir })({ resumeSessionId: sessionId })).model).toBe('gpt-recorded');
    await expect(launcher('codex', { codexSessionStoreDir })({ resumeSessionId: sessionId.replace('1', '2') }))
      .rejects.toMatchObject({ code: 'AGENT_RESUMED_MODEL_UNKNOWN' });
  });

  it('does not replace what the host saved with the recorded model', async () => {
    const codexSessionStoreDir = scratch();
    writeIndex(join(codexSessionStoreDir, 'sqlite'), { model: 'gpt-recorded' });
    const launch = launcher('codex', { codexSessionStoreDir });
    expect((await launch({ resumeSessionId: sessionId, resumedModelId: 'gpt-saved' })).model).toBe('gpt-saved');
    expect((await launch({ resumeSessionId: sessionId, resumedModelId: 'default' })).model).toBe('default');
  });

  it('reads the index of the native Codex home, newest first', async () => {
    const home = scratch();
    writeIndex(join(home, '.codex'), { version: 5, model: 'gpt-older' });
    writeIndex(join(home, '.codex'), { version: 12, model: 'gpt-newer' });
    writeIndex(join(home, 'moved'), { model: 'gpt-moved' });
    expect(await readCodexSessionModel({ sessionId: sessionId.toUpperCase(), env: { HOME: home } })).toBe('gpt-newer');
    expect(await readCodexSessionModel({ sessionId, env: { HOME: home, CODEX_HOME: join(home, 'moved') } })).toBe('gpt-moved');
    expect(await readCodexSessionModel({ sessionId, env: { HOME: home, CODEX_SQLITE_HOME: join(home, 'moved') } })).toBe('gpt-moved');
    // Settings may keep the index elsewhere, and one left behind here would name an old model.
    writeFileSync(join(home, '.codex', 'config.toml'), 'sqlite_home = "/elsewhere"\n');
    expect(await readCodexSessionModel({ sessionId, env: { HOME: home } })).toBeUndefined();
  });

  it.each([null, '', 'default', '--config', 'two words', 'line\nbreak', 'x'.repeat(201)])('does not use %j as a recorded model', async model => {
    const sqliteHome = scratch();
    writeIndex(sqliteHome, { model });
    expect(await readCodexSessionModel({ sessionId, env: {} }, { sqliteHome })).toBeUndefined();
  });

  it('reads nothing from a missing index, and rejects for one it cannot read', async () => {
    const sqliteHome = scratch();
    expect(await readCodexSessionModel({ sessionId, env: {} }, { sqliteHome: join(sqliteHome, 'missing') })).toBeUndefined();
    writeFileSync(join(sqliteHome, 'state_5.sqlite'), 'not a database');
    await expect(readCodexSessionModel({ sessionId, env: {} }, { sqliteHome })).rejects.toThrow();
    writeIndex(sqliteHome, { version: 6, model: 'gpt-recorded' });
    expect(await readCodexSessionModel({ sessionId: 'not-a-session', env: {} }, { sqliteHome })).toBeUndefined();
    mkdirSync(join(sqliteHome, 'state_7.sqlite'));
    expect(await readCodexSessionModel({ sessionId, env: {} }, { sqliteHome })).toBe('gpt-recorded');
  });

  const assistant = (requestedModel: unknown, more = {}) => JSON.stringify({ type: 'assistant', isSidechain: false, requestedModel, message: { model: 'answered-by-server' }, ...more });
  function writeTranscript(lines: readonly string[], { home = scratch(), project = '-workspace' } = {}): string {
    const dir = join(home, '.claude', 'projects', project);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.jsonl`), lines.join('\n') + (lines.at(-1)?.endsWith('}') ? '\n' : ''));
    return home;
  }

  it('resumes a Claude session on the last model its transcript asked for, with its suffix', async () => {
    const home = writeTranscript([
      assistant('vendor-first'), assistant('vendor-main[1m]'), assistant('vendor-subagent', { isSidechain: true }),
      JSON.stringify({ type: 'user', message: { content: '{"requestedModel":"vendor-quoted"}' } }),
      JSON.stringify({ type: 'assistant', message: { model: 'answered-by-server' } }), '{"type":"assistant","requestedModel":"vendor-cu',
    ]);
    expect((await launcher('claude')({ resumeSessionId: sessionId, env: { HOME: home } })).model).toBe('vendor-main[1m]');
    expect(await readClaudeSessionModel({ sessionId, env: { HOME: '/nowhere', CLAUDE_CONFIG_DIR: join(home, '.claude') } })).toBe('vendor-main[1m]');
  });

  it('skips a line of a Claude transcript that is not whole JSON', async () => {
    for (const damaged of ['{"type":"assistant","requestedModel":"vendor-cut}', 'null "requestedModel"']) {
      const home = writeTranscript([assistant('vendor-main'), damaged, JSON.stringify({ type: 'user' })]);
      expect(await readClaudeSessionModel({ sessionId, env: { HOME: home } })).toBe('vendor-main');
    }
  });

  it('does not guess from a Claude transcript that is unclear', async () => {
    const env = (home: string) => ({ sessionId, env: { HOME: home } });
    expect(await readClaudeSessionModel(env(scratch()))).toBeUndefined();
    expect(await readClaudeSessionModel(env(writeTranscript([JSON.stringify({ type: 'assistant', message: { model: 'answered-by-server' } })])))).toBeUndefined();
    expect(await readClaudeSessionModel(env(writeTranscript([assistant('--flag')])))).toBeUndefined();
    const copied = writeTranscript([assistant('vendor-first')]);
    expect(await readClaudeSessionModel({ sessionId: '../escape', env: { HOME: copied } })).toBeUndefined();
    writeTranscript([assistant('vendor-second')], { home: copied, project: '-other' });
    expect(await readClaudeSessionModel(env(copied))).toBeUndefined();
  });

  it('reads only the end of a long Claude transcript', async () => {
    const filler = JSON.stringify({ type: 'user', text: 'x'.repeat(1024 * 1024) });
    const home = writeTranscript([assistant('vendor-early'), filler, filler, filler, filler, assistant('vendor-late')]);
    expect(await readClaudeSessionModel({ sessionId, env: { HOME: home } })).toBe('vendor-late');
    const early = writeTranscript([assistant('vendor-early'), filler, filler, filler, filler]);
    expect(await readClaudeSessionModel({ sessionId, env: { HOME: early } })).toBeUndefined();
  });

  it('refuses settings of an unexpected size', async () => {
    const home = scratch();
    writeIndex(join(home, '.codex'), { model: 'gpt-recorded' });
    writeFileSync(join(home, 'big.toml'), '#'.repeat(1024 * 1024 + 1));
    symlinkSync(join(home, 'big.toml'), join(home, '.codex', 'config.toml'));
    await expect(readCodexSessionModel({ sessionId, env: { HOME: home } })).rejects.toThrow('larger than expected');
  });

  it('reports a record it cannot read, then refuses as if there were none', async () => {
    const codexSessionStoreDir = scratch();
    mkdirSync(join(codexSessionStoreDir, 'sqlite'));
    writeFileSync(join(codexSessionStoreDir, 'sqlite', 'state_5.sqlite'), 'not a database');
    const reportError = vi.fn(() => true);
    await expect(launcher('codex', { codexSessionStoreDir, reportError })({ resumeSessionId: sessionId })).rejects.toMatchObject({ code: 'AGENT_RESUMED_MODEL_UNKNOWN' });
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ context: expect.objectContaining({ attributes: expect.objectContaining({ wanted: 'session-model' }) }) }));
  });
});

import { chmod, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { detectAgentsStream, type AgentDetectionModelOptions, type NativeDiscoveryPolicy } from '../detection.js';
import { createAgentRuntimeState } from '../runtime-state.js';

async function collect<T>(rows: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const row of rows) result.push(row);
  return result;
}

it.skipIf(process.platform === 'win32')('ignores cached denied agents, discovers models on an invocable versionless wrapper and refuses a missing wrapper', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'discovery-policy-'));
  try {
    const state = createAgentRuntimeState({});
    const calls = path.join(root, 'calls');
    const opencode = path.join(root, 'opencode');
    const crush = path.join(root, 'crush');
    await writeFile(opencode, '#!/bin/sh\nprintf "%s\\n" "opencode $*" >> "${0%/*}/calls"\nprintf "%s\\n" "1.2.3"\n');
    await writeFile(crush, '#!/bin/sh\nprintf "%s\\n" "crush $*" >> "${0%/*}/calls"\ncase "$1" in\n  --version) exit 1 ;;\n  models) printf "%s\\n" "provider/live-model" ;;\n  *) exit 2 ;;\nesac\n');
    await Promise.all([chmod(opencode, 0o755), chmod(crush, 0o755)]);

    const env = { HOME: root, PATH: root };
    const options = { state, env, configuredEnvByAgent: { opencode: { OPENCODE_BIN: opencode }, crush: { CRUSH_BIN: crush } } };
    const [cached] = await collect(detectAgentsStream({ agentIds: ['opencode'] }, options));
    expect(cached?.available).toBe(true);
    expect(state.detections.size).toBe(1);
    await writeFile(calls, '');

    const discoveryPolicy: NativeDiscoveryPolicy = {
      admitAgent: ({ def }) => def.id === 'crush',
      allowProbe: ({ stage }) => stage === 'version' || stage === 'models',
      missingVersion: () => 'allow-invocable',
    };
    const selection = { agentIds: ['opencode', 'crush'] };
    const [row, ...extra] = await collect(detectAgentsStream(selection, { ...options, discoveryPolicy, force: true }));
    expect(extra).toEqual([]);
    expect({ id: row?.id, available: row?.available, version: row?.version, source: row?.modelsSource })
      .toEqual({ id: 'crush', available: true, version: null, source: 'live' });
    expect(row?.models.map(model => model.id)).toContain('provider/live-model');
    expect(await readFile(calls, 'utf8')).toBe('crush --version\ncrush models\n');
    expect(state.detections.size).toBe(1);

    await rm(crush);
    const removed = await collect(detectAgentsStream(selection, { ...options, discoveryPolicy: { ...discoveryPolicy } }));
    expect(removed.map(agent => [agent.id, agent.available])).toEqual([['crush', false]]);
    const missing = await collect(detectAgentsStream(selection, { ...options, discoveryPolicy, force: true }));
    expect(missing.map(agent => [agent.id, agent.available])).toEqual([['crush', false]]);
    expect(await readFile(calls, 'utf8')).toBe('crush --version\ncrush models\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('uses only the explicit discovery environment and cwd for version-only admission', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'scoped-discovery-'));
  try {
    const bin = path.join(root, 'opencode');
    const calls = path.join(root, 'calls');
    await writeFile(bin, [
      '#!/bin/sh',
      'printf "%s|%s|%s|%s\\n" "$*" "$PWD" "$HOME" "${AMBIENT_PROFILE-unset}" >> "$PROBE_CALLS"',
      'printf "%s\\n" "1.2.3"',
      '',
    ].join('\n'));
    await chmod(bin, 0o755);
    const rows = await collect(detectAgentsStream({ agentIds: ['opencode'] }, {
      env: { HOME: '/ambient', AMBIENT_PROFILE: 'ambient' },
      modelContextByAgent: { opencode: { executable: bin, cwd: root, env: { HOME: root, PATH: root, PROBE_CALLS: calls } } },
      discoveryPolicy: {
        admitAgent: () => true,
        allowProbe: ({ stage }) => stage === 'version',
        missingVersion: () => 'unavailable',
      },
    }));
    expect(rows.map(({ id, available, version, models, modelCatalog }) => [id, available, version, models, modelCatalog]))
      .toEqual([['opencode', true, '1.2.3', [], undefined]]);
    expect(await readFile(calls, 'utf8')).toBe(`--version|${root}|${root}|unset\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('closes an aborted scan without resolving or probing later agents', async () => {
  const controller = new AbortController();
  const reason = new Error('scan replaced');
  const seen: string[] = [];
  const stream = detectAgentsStream({ agentIds: ['opencode', 'crush'] }, {
    signal: controller.signal,
    discoveryPolicy: {
      admitAgent({ def }) {
        seen.push(def.id);
        controller.abort(reason);
        return true;
      },
      allowProbe() { throw new Error('an aborted scan cannot probe'); },
      missingVersion: () => 'unavailable',
    },
  });
  await expect(stream.next()).rejects.toBe(reason);
  expect(seen).toHaveLength(1);
  expect(await stream.next()).toEqual({ value: undefined, done: true });
});

it('uses the injected probe only for admitted agents and reuses equivalent stage and launch scopes', async () => {
  const calls: string[] = [];
  const catalogs = new Set();
  const probeAgent: NonNullable<AgentDetectionModelOptions['probeAgent']> = async ({ def }, { deps, runDiscoveryStage }) => {
    calls.push(def.id);
    catalogs.add(deps?.cache);
    await runDiscoveryStage?.('models', async () => { calls.push('models'); });
    return { ...def, available: true, models: [], modelsSource: 'fallback' };
  };
  const options = { state: createAgentRuntimeState({}), env: { PATH: '/unused' }, probeAgent };
  const selection = { agentIds: ['opencode', 'crush'] };
  const scan = (models: boolean, force = false, root = '/one') => collect(detectAgentsStream(selection, {
    ...options, force, configuredEnvByAgent: { crush: { HOME: root } },
    discoveryPolicy: {
      admitAgent: ({ def }) => def.id === 'crush',
      allowProbe: ({ stage }) => stage === 'version' || (models && stage === 'models'),
      missingVersion: () => 'allow-invocable',
    },
  }));
  expect((await scan(false)).map(row => row.id)).toEqual(['crush']);
  await scan(false);
  await scan(false, true);
  expect(calls).toEqual(['crush', 'crush']);
  expect(catalogs.size).toBe(1);
  await scan(true);
  await scan(true, false, '/two');
  expect(calls).toEqual(['crush', 'crush', 'crush', 'models', 'crush', 'models']);
  expect(catalogs.size).toBe(3);
});

it('starts no probe if policy evaluation cancels the scan while preparing another agent', async () => {
  const controller = new AbortController();
  const reason = new Error('stage policy cancelled the scan');
  const admitted: string[] = [];
  const probed: string[] = [];
  const scan = detectAgentsStream({ agentIds: ['crush', 'opencode'] }, {
    signal: controller.signal,
    state: createAgentRuntimeState({}),
    discoveryPolicy: {
      admitAgent: ({ def }) => { admitted.push(def.id); return true; },
      allowProbe({ def }) {
        if (def.id === 'crush') controller.abort(reason);
        return true;
      },
      missingVersion: () => 'allow-invocable',
    },
    async probeAgent({ def }) {
      probed.push(def.id);
      return { ...def, available: true, models: [], modelsSource: 'fallback' };
    },
  });
  await expect(scan.next()).rejects.toBe(reason);
  expect(admitted).toEqual(['opencode', 'crush']);
  expect(probed).toEqual([]);
});

it.skipIf(process.platform === 'win32')('observes the default version subprocess and extends its inventory result', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'observed-discovery-'));
  try {
    const bin = path.join(root, 'opencode');
    await writeFile(bin, '#!/bin/sh\nprintf "1.2.3\\n"\n', { mode: 0o755 });
    const events: Array<Parameters<NonNullable<NativeDiscoveryPolicy['observeProcess']>>[0]> = [];
    const options = {
      state: createAgentRuntimeState({}),
      env: { HOME: root, PATH: root },
      discoveryPolicy: {
        admitAgent: () => true, allowProbe: ({ stage }) => stage === 'version',
        missingVersion: () => 'unavailable', observeProcess: event => events.push(event),
      } satisfies NativeDiscoveryPolicy,
    };
    const selection = { agentIds: ['opencode'] };
    const [extended] = await collect(detectAgentsStream(selection, {
      ...options, wrapProbeAgent: async ({ run }) => ({ ...await run(), name: 'Observed runtime' }),
    }));
    expect(extended).toMatchObject({ available: true, version: '1.2.3', name: 'Observed runtime' });
    expect(events).toMatchObject([
      { def: { id: 'opencode' }, stage: 'version', kind: 'spawn', pid: expect.any(Number) },
      { def: { id: 'opencode' }, stage: 'version', kind: 'close', pid: events[0]?.pid, code: 0, signal: null },
    ]);
    expect((await collect(detectAgentsStream(selection, options)))[0]?.name).toBe('OpenCode');
    expect(events).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('reprobes when a scoped executable appears or is replaced at the same path', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'discovery-executable-identity-'));
  try {
    const executable = path.join(root, 'opencode');
    const state = createAgentRuntimeState({});
    const events: string[] = [];
    const options = {
      state,
      modelContextByAgent: { opencode: { executable, cwd: root, env: { HOME: root, PATH: root } } },
      discoveryPolicy: {
        admitAgent: () => true,
        allowProbe: ({ stage }: { stage: string }) => stage === 'version',
        missingVersion: () => 'unavailable' as const,
        observeProcess: ({ kind, stage }: Parameters<NonNullable<NativeDiscoveryPolicy['observeProcess']>>[0]) => {
          events.push(`${stage}:${kind}`);
        },
      },
    };
    const scan = () => collect(detectAgentsStream({ agentIds: ['opencode'] }, options));
    expect(await scan()).toMatchObject([{ available: false }]);
    events.length = 0;

    await writeFile(executable, '#!/bin/sh\nprintf "1.0.0\n"\n', { mode: 0o755 });
    expect(await scan()).toMatchObject([{ available: true, version: '1.0.0' }]);
    expect(await scan()).toMatchObject([{ available: true, version: '1.0.0' }]);
    expect(events).toEqual(['version:spawn', 'version:close']);

    const replacement = path.join(root, 'replacement');
    await writeFile(replacement, '#!/bin/sh\nprintf "2.0.0\n"\n', { mode: 0o755 });
    await rename(replacement, executable);
    expect(await scan()).toMatchObject([{ available: true, version: '2.0.0' }]);
    expect(events).toEqual(['version:spawn', 'version:close', 'version:spawn', 'version:close']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

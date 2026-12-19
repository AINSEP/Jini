import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { detectAgentsStream, type NativeDiscoveryPolicy } from '../detection.js';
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
    await writeFile(opencode, '#!/bin/sh\nprintf "%s\\n" "opencode $*" >> "$PROBE_CALLS"\nprintf "%s\\n" "1.2.3"\n');
    await writeFile(crush, '#!/bin/sh\nprintf "%s\\n" "crush $*" >> "$PROBE_CALLS"\ncase "$1" in\n  --version) exit 1 ;;\n  models) printf "%s\\n" "provider/live-model" ;;\n  *) exit 2 ;;\nesac\n');
    await Promise.all([chmod(opencode, 0o755), chmod(crush, 0o755)]);

    const env = { HOME: root, PATH: root, PROBE_CALLS: calls };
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
    const missing = await collect(detectAgentsStream(selection, { ...options, discoveryPolicy }));
    expect(missing.map(agent => [agent.id, agent.available])).toEqual([['crush', false]]);
    expect(await readFile(calls, 'utf8')).toBe('crush --version\ncrush models\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ files: [] as string[] }));

// Every fake CLI is slow enough that the others' checks pile up behind the one that is running.
vi.mock('node:child_process', () => ({
  execFile: (file: string, _args: string[], _options: unknown, done: (error: Error | null, result?: { stdout: string; stderr: string }) => void) => {
    spawned.files.push(file);
    setTimeout(() => done(null, { stdout: '1.2.3\n', stderr: '' }), 5);
  },
}));

import { detectAgentsStream } from '../detection.js';
import { createAgentRuntimeState } from '../runtime-state.js';

const directory = mkdtempSync(path.join(tmpdir(), 'preferred-agents-'));
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

function fakeCli(name: string): string {
  const file = path.join(directory, name);
  writeFileSync(file, '#!/bin/sh\n', 'utf8');
  chmodSync(file, 0o755);
  return file;
}

it('streams the preferred agent first and runs no other check until it is done', async () => {
  const bins = { aider: fakeCli('aider'), cline: fakeCli('cline'), 'cursor-agent': fakeCli('cursor-agent') };
  const stream = detectAgentsStream({ agentIds: Object.keys(bins) }, {
    state: createAgentRuntimeState({}),
    configuredEnvByAgent: { aider: { AIDER_BIN: bins.aider }, cline: { CLINE_BIN: bins.cline }, 'cursor-agent': { CURSOR_AGENT_BIN: bins['cursor-agent'] } },
    preferredAgentIds: ['cursor-agent'],
  });
  const first = await stream.next();
  expect(first.value?.id).toBe('cursor-agent');
  // At most the one check already running when the turn was taken belongs to another agent.
  expect(spawned.files.filter(file => file !== bins['cursor-agent']).length).toBeLessThanOrEqual(1);
  const rest: string[] = [];
  for await (const row of stream) rest.push(row.id);
  expect(rest.sort()).toEqual(['aider', 'cline']);
});

import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opencodeAgentDef } from '@jini-ai/agent-runtime';
import { wireChildLifecycle } from '../child-lifecycle.js';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createFakeChild, createDef, stopResult } from './r8a-rig.js';
import { agentRuntimeFixture } from './runtime-fixture.js';
// The reader checks the filesystem timestamp as well as the log record. A real
// filesystem clock can trail the frozen run start even for a newly created file.
function writeSessionLog(file: string, text: string) {
  writeFileSync(file, text);
  const written = new Date();
  utimesSync(file, written, written);
  expect(statSync(file).mtimeMs).toBe(written.getTime());
}

async function fixture(overrides: Partial<Parameters<typeof wireChildLifecycle>[0]> = {}, lifecycleOptions: Parameters<typeof createRunLifecycle>[1] = {}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, lifecycleOptions);
  const { run } = await lifecycle.start({ contextRef: 'child-events' });
  const child = createFakeChild(7100);
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => { events.push(event); } });
  const ctx: Parameters<typeof wireChildLifecycle>[0] = {
    runId: run.id, lifecycle, child: child as unknown as ChildProcess,
    streams: agentRuntimeFixture().streams, strategies: agentRuntimeFixture().strategies, identityKind: agentRuntimeFixture().models.identityKind,
    def: createDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' }),
    streamFormat: 'claude-stream-json', onCleanupFailure: vi.fn(), cleanupStagedFiles: async () => {},
    journal: undefined, continuation: undefined, classifyFailure: undefined,
    bufferedStdoutMaxBytes: 1024, expectsJiniBridge: false, bridgeProbeEntry: undefined,
    probeMcpBridge: vi.fn(), listProcessSnapshots: async () => [],
    collectProcessTreePids: () => [], stopProcesses: async () => stopResult, ...overrides,
  };
  return { ctx, child, lifecycle, runId: run.id, events };
}

it.each([false, true])('surfaces a silent provider error only while it remains the last session event (retry %s)', async retry => {
  const home = mkdtempSync(join(tmpdir(), 'quiet-provider-'));
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  try {
    const rig = await fixture({ def: createDef(opencodeAgentDef), streamFormat: 'json-event-stream',
      childEnv: { XDG_DATA_HOME: home }, resumeSessionId: 'ses_here' });
    wireChildLifecycle(rig.ctx);
    const dir = join(home, 'opencode', 'log');
    mkdirSync(dir, { recursive: true });
    const timestamp = new Date().toISOString();
    const reason = 'Free usage limit reached';
    const line = `timestamp=${timestamp} level=ERROR message="stream error" session.id=ses_here small=false error.error="${reason}"`;
    const file = join(dir, 'run.log');
    writeSessionLog(file, line);
    await vi.advanceTimersByTimeAsync(2500);
    expect(JSON.stringify(rig.events)).not.toContain(reason);
    if (retry) writeSessionLog(file, line + `\ntimestamp=${timestamp} level=INFO message="retry" session.id=ses_here`);
    await vi.advanceTimersByTimeAsync(9500);
    expect(JSON.stringify(rig.events).includes(reason)).toBe(!retry);
    // An error frame would end the chat although the child is still running.
    expect(JSON.stringify(rig.events)).not.toMatch(/"(?:event|kind|type)":"error"/);
    rig.child.emit('close', 0, null);
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  }
});

it.each(['ses_here', 'ses_other', ''])('isolates an interleaved quota error for "%s"', async session => {
  const home = mkdtempSync(join(tmpdir(), 'quiet-provider-'));
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  try {
    const rig = await fixture({ def: createDef(opencodeAgentDef), streamFormat: 'json-event-stream',
      startingModel: 'opencode/example-free', childEnv: { XDG_DATA_HOME: home }, resumeSessionId: 'ses_here' });
    wireChildLifecycle(rig.ctx);
    const dir = join(home, 'opencode', 'log');
    mkdirSync(dir, { recursive: true });
    const at = 'timestamp=' + new Date().toISOString();
    writeSessionLog(join(dir, 'run.log'), [
      at + ' level=ERROR message="stream error" session.id=' + session + ' small=false error.error="Free usage limit reached"',
      at + ' level=INFO message="retry" session.id=ses_another',
    ].join('\n'));
    await vi.advanceTimersByTimeAsync(12000);
    expect(JSON.stringify(rig.events).includes('Free usage limit reached')).toBe(session === 'ses_here');
    expect(rig.child.killed).toBe(session === 'ses_here');
    rig.child.emit('close', 1, null);
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  }
});

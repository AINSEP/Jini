import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { terminateChildTreeBestEffort } from '../event-cleanup.js';
import type { AgentCleanupFailureContext, TerminateChildTreeDeps } from '../contracts.js';
import { createFakeChild, createDef, createRig, stopResult, type SpawnPort } from './r8a-rig.js';

const failures = [
  { stage: 'list', phase: 'cancel', visited: ['list'] },
  { stage: 'collect', phase: 'acp-attach-failure', visited: ['list', 'collect'] },
  { stage: 'stop', phase: 'pi-rpc-attach-failure', visited: ['list', 'collect', 'stop'] },
] as const;
type FailureCase = typeof failures[number];
type KillOutcome = 'available' | 'throws' | 'already killed';

function cleanupFixture({ stage, killOutcome }: { stage: FailureCase['stage']; killOutcome: KillOutcome }) {
  const child = createFakeChild(6600);
  const visited: string[] = [];
  const failure = new Error(`Process ${stage} refused`);
  const reported: AgentCleanupFailureContext[] = [];
  const deps: TerminateChildTreeDeps = {
    listProcessSnapshots: async () => {
      visited.push('list');
      if (stage === 'list') throw failure;
      return [{ pid: 6600, ppid: 1, command: 'fixture-agent' }];
    },
    collectProcessTreePids: () => {
      visited.push('collect');
      if (stage === 'collect') throw failure;
      return [6600];
    },
    stopProcesses: async () => {
      visited.push('stop');
      throw failure;
    },
  };
  const onCleanupFailure = vi.fn((context: AgentCleanupFailureContext) => {
    visited.push('report');
    reported.push(context);
    throw new Error('Host diagnostic sink refused');
  });
  child.killed = killOutcome === 'already killed';
  child.kill = vi.fn(() => {
    visited.push('kill');
    if (killOutcome === 'throws') throw new Error('Direct kill refused');
    child.killed = true;
    return true;
  });
  return { child, deps, failure, visited, reported, onCleanupFailure };
}

describe.each(failures)('process cleanup after $stage fails', ({ stage, phase, visited }) => {
  it.each(['available', 'throws', 'already killed'] as const)(
    'contains a throwing diagnostic sink when the child is %s', async killOutcome => {
      const rig = cleanupFixture({ stage, killOutcome });
      await expect(terminateChildTreeBestEffort({
        deps: rig.deps, child: rig.child as unknown as ChildProcess,
        runId: 'cleanup-run', phase, onCleanupFailure: rig.onCleanupFailure,
      })).resolves.toBeUndefined();
      expect(rig.onCleanupFailure).toHaveBeenCalledTimes(1);
      expect(rig.reported).toEqual([{ runId: 'cleanup-run', phase, pid: 6600, error: rig.failure }]);
      expect(rig.reported[0]?.error).toBe(rig.failure);
      expect(rig.visited).toEqual([...visited, 'report', ...(killOutcome === 'already killed' ? [] : ['kill'])]);
      if (killOutcome === 'already killed') expect(rig.child.kill).not.toHaveBeenCalled();
      else expect(rig.child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    },
  );
});

it('cancels and cleans a running child when tree stopping and the diagnostic sink both fail', async () => {
  const child = createFakeChild(6601);
  const failure = new Error('Tree stop refused');
  const spawn: SpawnPort = () => {
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  };
  const stopProcesses = vi.fn(async (): Promise<typeof stopResult> => { throw failure; });
  const rig = createRig({ def: createDef(), spawn, stopProcesses });
  rig.onCleanupFailure.mockImplementation(() => { throw new Error('Host diagnostic sink refused'); });
  child.kill = vi.fn(() => {
    child.killed = true;
    // Close follows the fallback signal, so successful cancellation cannot be supplied by the test independently.
    queueMicrotask(() => { child.emit('exit', null, 'SIGKILL'); child.emit('close', null, 'SIGKILL'); });
    return true;
  });
  const runId = await rig.start();
  await rig.executor.run({ runId, agentId: 'r8a-agent', prompt: 'hi', cwd: '/work' });
  expect(rig.events).toEqual(['acquire']);
  await rig.lifecycle.cancel({ runId });
  expect((await rig.lifecycle.waitForTerminal({ runId })).state).toBe('cancelled');
  expect(stopProcesses).toHaveBeenCalledTimes(1);
  expect(rig.onCleanupFailure).toHaveBeenCalledExactlyOnceWith({ runId, phase: 'cancel', pid: 6601, error: failure });
  expect(rig.onCleanupFailure.mock.calls[0]?.[0].error).toBe(failure);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(rig.events).toEqual(['acquire', 'release', 'cleanup']);
});

/**
 * @file Whether a launch that recorded no clean stop ended unexpectedly or is still running. It is
 * judged on this machine's process list, so a file copied from another machine cannot be judged.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import type { TraceLaunchStatus } from '@jini-ai/core/contracts/observability';
import { currentLaunchId, RUNNING_WITHIN_MS } from './launch.js';

export interface ProcessState {
  alive: boolean;
  /** When the process now holding the pid started, epoch milliseconds. Absent when unknown. */
  startedAt?: number | undefined;
}
export type ProcessProbe = (pid: number) => Promise<ProcessState>;

const COMMAND_TIMEOUT_MS = 2_000;
/** Clock and `ps` rounding between a process start and the launch's last beat. */
const START_SLACK_MS = 10_000;
/** The boot time is derived from uptime, so it moves a little with the clock. */
const BOOT_SLACK_MS = 60_000;

/** A process of another user cannot be signalled but does exist. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** `ps` prints the age as `[[days-]hours:]minutes:seconds`. */
function elapsedMs(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return undefined;
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = match.slice(1).map(part => Number(part ?? 0));
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

function startTime(pid: number): Promise<number | undefined> {
  if (pid === process.pid) return Promise.resolve(Date.now() - process.uptime() * 1000);
  if (process.platform === 'win32') return Promise.resolve(undefined);
  return new Promise(resolve => {
    execFile('ps', ['-o', 'etime=', '-p', String(pid)], { timeout: COMMAND_TIMEOUT_MS }, (error, stdout) => {
      const age = error ? undefined : elapsedMs(String(stdout));
      resolve(age === undefined ? undefined : Date.now() - age);
    });
  });
}

export const probeProcess: ProcessProbe = async pid => (
  isAlive(pid) ? { alive: true, startedAt: await startTime(pid) } : { alive: false });

/** Without a start time, only a recent beat or a reboot since the last one settles it. */
function statusByBeat(lastSeenAt: number, now: number): TraceLaunchStatus {
  if (now - lastSeenAt <= RUNNING_WITHIN_MS) return 'running';
  return lastSeenAt < now - os.uptime() * 1000 - BOOT_SLACK_MS ? 'ended_unexpectedly' : 'unknown';
}

export async function launchStatus(
  launch: { launchId: string; pid: number; lastSeenAt: number; stoppedAt: number | null },
  { now, probe }: { now: number; probe: ProcessProbe },
): Promise<TraceLaunchStatus> {
  if (launch.stoppedAt !== null) return 'stopped';
  if (launch.launchId === currentLaunchId()) return 'running';
  const state = await probe(launch.pid);
  if (!state.alive) return 'ended_unexpectedly';
  if (state.startedAt === undefined) return statusByBeat(launch.lastSeenAt, now);
  // A process younger than the last beat only reuses the pid.
  return state.startedAt > launch.lastSeenAt + START_SLACK_MS ? 'ended_unexpectedly' : 'running';
}

/**
 * Exit when the live parent differs from the boot parent, or a supplied dev ancestor is gone.
 * Probe the boot parent before arming; only ESRCH confirms death, permission errors are inconclusive.
 * The host supplies an opt-out for intentional daemonization and an ancestor PID for wrapper launches.
 * process.exit() from a poll fires the host's existing process.on("exit") listener,
 * so child teardown uses the same hooks as other termination paths; no second cleanup is needed.
 * Keep the polling timer referenced so watching lasts for the process's lifetime.
 */
/**
 * The process-level effects the watchdog needs, injected so every branch is testable with fakes;
 * {@link startOwnParentWatchdog}'s callers wire the live `process`/`console`/`setInterval` at the
 * composition edge (the host's entry module).
 */
export type ParentWatchdogEvent =
  /** The escape hatch is set; no probe or poll is armed. `disableEnvName` is the variable that was set. */
  | { readonly kind: "disabled"; readonly disableEnvName: string }
  /** The recorded parent was already gone when the boot probe ran; the process exits. */
  | { readonly kind: "parent-gone-at-boot"; readonly parentPid: number }
  /** The supervisor-pid variable is not a positive integer; only that check is disabled. */
  | { readonly kind: "invalid-supervisor-pid"; readonly envName: string; readonly raw: string }
  /** The dev supervisor is confirmed gone (`ESRCH`); the process exits. */
  | { readonly kind: "supervisor-gone"; readonly supervisorPid: number }
  /** The live parent pid differs from the one recorded at boot; the process exits. */
  | { readonly kind: "parent-reparented"; readonly parentPid: number; readonly currentPid: number };

export interface ParentWatchdogPorts {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The host's env variable names: `disable` (set to `"1"` to opt out) and `devSupervisorPid`. */
  readonly envNames: { readonly disable: string; readonly devSupervisorPid: string };
  /** Read on every poll: the live parent pid (Node updates `process.ppid` after a reparent). */
  readonly ppid: () => number;
  /** `process.kill(pid, 0)` — throws an `ErrnoException` when the pid cannot be signalled. */
  readonly signalZero: (pid: number) => void;
  readonly exit: (code: number) => void;
  /**
   * Receives every watchdog event. The host owns the wording, the line prefix and whether an event
   * goes to its info or error stream; events that end the process are reported before `exit` runs.
   */
  readonly report: (event: ParentWatchdogEvent) => void;
  readonly setInterval: (callback: () => void, ms: number) => unknown;
}

const POLL_INTERVAL_MS = 3_000;

// Probe before accepting the boot parent as the reparenting baseline.
function parentGoneAtBoot({ ports, bootPpid }: { ports: ParentWatchdogPorts; bootPpid: number }): boolean {
  try {
    ports.signalZero(bootPpid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      ports.report({ kind: "parent-gone-at-boot", parentPid: bootPpid });
      ports.exit(1);
      return true;
    }
  }
  return false;
}

/** The dev-supervisor pid variable as a positive integer pid, or `undefined` (reporting an invalid value). */
function resolveDevSupervisorPid(ports: ParentWatchdogPorts): number | undefined {
  const rawSupervisorPid = ports.env[ports.envNames.devSupervisorPid];
  if (rawSupervisorPid === undefined) return undefined;
  const parsed = Number(rawSupervisorPid);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  ports.report({ kind: "invalid-supervisor-pid", envName: ports.envNames.devSupervisorPid, raw: rawSupervisorPid });
  return undefined;
}

/** One supervisor liveness check: exits only on a confirmed (`ESRCH`) absence. */
function checkDevSupervisor({ ports, devSupervisorPid }: { ports: ParentWatchdogPorts; devSupervisorPid: number }): void {
  try {
    ports.signalZero(devSupervisorPid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      // Permission errors do not establish death.
      return;
    }
    ports.report({ kind: "supervisor-gone", supervisorPid: devSupervisorPid });
    ports.exit(1);
  }
}

/** One poll: a reparent or a confirmed-dead dev supervisor self-terminates this process. */
function pollParents({ ports, bootPpid, devSupervisorPid }: { ports: ParentWatchdogPorts; bootPpid: number; devSupervisorPid: number | undefined }): void {
  const currentPpid = ports.ppid();
  if (currentPpid !== bootPpid) {
    ports.report({ kind: "parent-reparented", parentPid: bootPpid, currentPid: currentPpid });
    ports.exit(1);
    return;
  }
  if (devSupervisorPid !== undefined) checkDevSupervisor({ ports, devSupervisorPid });
}

/**
 * Arms the parent watchdog described in this file's header.
 * @complexity O(1) per poll.
 */
export function startOwnParentWatchdog(ports: ParentWatchdogPorts, _options: Record<string, never> = {}): void {
  if (ports.env[ports.envNames.disable] === "1") {
    ports.report({ kind: "disabled", disableEnvName: ports.envNames.disable });
    return;
  }

  const bootPpid = ports.ppid();
  if (parentGoneAtBoot({ ports, bootPpid })) return;
  const devSupervisorPid = resolveDevSupervisorPid(ports);

  // Keep watching even when no other event-loop work remains.
  ports.setInterval(() => pollParents({ ports, bootPpid, devSupervisorPid }), POLL_INTERVAL_MS);
}

/** Arm the launchChild IPC channel without keeping an otherwise idle Node program alive.
 * Consume the marker before this process can pass its environment to another generation.
 */
export function watchParentAndExit(): void {
  if (process.env.JINI_WATCH_PARENT !== "1") return;
  delete process.env.JINI_WATCH_PARENT;
  if (!process.connected) process.exit(1);
  process.once("disconnect", () => process.exit(1));
  process.channel?.unref();
}

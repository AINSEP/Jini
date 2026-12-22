import { createInactivityWatchdog, type InactivityWatchdog } from './close-status.js';

/** Host choices for a run's watchdog. Every field is optional; omitting them all keeps the plain inactivity timeout. */
export interface RunWatchdogOptions {
  /** Limit for the first counted activity. Defaults to `inactivityTimeoutMs`. */
  readonly startupTimeoutMs?: number;
  /** Which emitted events count as activity. Defaults to every event except startup timing. */
  readonly isActivity?: (required: { readonly event: string; readonly data: unknown }) => boolean;
  /** Stop the timers while the run is suspended for the person's input or a daemon-run operation. */
  readonly pauseWhileSuspended?: boolean;
  /** Told `true` after `afterMs` of silence and `false` when activity resumes. Never ends the run. */
  readonly idleWarning?: { readonly afterMs: number; readonly onChange: (idle: boolean) => void };
  /** A run that times out after reporting its final usage ends as succeeded. */
  readonly succeedAfterUsage?: boolean;
}

export interface RunWatchdogExpiry { readonly completed: boolean }

export interface RunWatchdog extends InactivityWatchdog {
  observe?(required: { readonly event: string; readonly data: unknown }): void;
  setPaused?(paused: boolean): void;
}

interface State { started: boolean; paused: boolean; cancelled: boolean; idle: boolean; usage: boolean; errored: boolean }

/** Events that may follow a final usage report without meaning the agent is working again. */
const AFTER_USAGE: ReadonlySet<string> = new Set(['usage', 'status', 'turn_end', 'raw']);

function noteUsage({ state, event, data }: { state: State; event: string; data: unknown }): void {
  if (event === 'error') state.errored = true;
  if (event !== 'agent') return;
  const type = (data as { type?: string }).type ?? '';
  if (type === 'usage') state.usage = true;
  else if (!AFTER_USAGE.has(type)) state.usage = false;
}

function createIdleNotifier({ state, idleWarning }: { state: State; idleWarning: RunWatchdogOptions['idleWarning'] }) {
  return function setIdle(idle: boolean): void {
    if (state.idle === idle) return;
    state.idle = idle;
    try {
      idleWarning?.onChange(idle);
    } catch {
      // A host's warning callback must not disturb the run or its kill timer.
    }
  };
}

function createTimers({ state, timeoutMs, options, onExpire, setIdle }: {
  state: State; timeoutMs: number | undefined; options: RunWatchdogOptions; onExpire: () => void; setIdle: (idle: boolean) => void;
}) {
  let timers: InactivityWatchdog[] = [];
  const disarm = (): void => {
    for (const timer of timers) timer.cancel({});
    timers = [];
  };
  const arm = (): void => {
    disarm();
    if (state.cancelled || state.paused) return;
    const limit = state.started ? timeoutMs : options.startupTimeoutMs ?? timeoutMs;
    if (limit !== undefined) timers.push(createInactivityWatchdog({ timeoutMs: limit, onTimeout: onExpire }));
    if (options.idleWarning) timers.push(createInactivityWatchdog({ timeoutMs: options.idleWarning.afterMs, onTimeout: () => setIdle(true) }));
  };
  return { arm, disarm };
}

export function createRunWatchdog({ timeoutMs, onTimeout }: { readonly timeoutMs: number | undefined; readonly onTimeout: (expiry: RunWatchdogExpiry) => void }, options: RunWatchdogOptions = {}): RunWatchdog {
  const state: State = { started: false, paused: false, cancelled: false, idle: false, usage: false, errored: false };
  const setIdle = createIdleNotifier({ state, idleWarning: options.idleWarning });
  const onExpire = () => onTimeout({ completed: options.succeedAfterUsage === true && state.usage && !state.errored });
  const { arm, disarm } = createTimers({ state, timeoutMs, options, onExpire, setIdle });
  const noteActivity = (): void => {
    state.started = true;
    setIdle(false);
    arm();
  };
  arm();
  return {
    noteActivity,
    observe({ event, data }) {
      noteUsage({ state, event, data });
      if (options.isActivity?.({ event, data }) !== false) noteActivity();
    },
    setPaused(paused) {
      if (!options.pauseWhileSuspended || state.paused === paused) return;
      state.paused = paused;
      setIdle(false);
      arm();
    },
    cancel() {
      state.cancelled = true;
      disarm();
    },
  };
}

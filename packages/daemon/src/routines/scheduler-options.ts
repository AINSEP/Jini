import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { randomUUID } from 'node:crypto';
import { createTimeoutScheduler, type SchedulerPort } from '../scheduler.js';
import { DEFAULT_ROUTINE_GRACE_MS } from './missed-slots.js';
import type { RoutineToolContentPolicies } from './action-gate.js';
import type { RoutineRun } from './types.js';

export interface RoutineServiceOptions {
  routineToolContentPolicies?: RoutineToolContentPolicies;
  maxConcurrentRuns?: number;
  maxConcurrentRunsByKind?: Readonly<Record<string, number>>;
  now?: () => number; monotonicNow?: () => number; newId?: () => string; timers?: SchedulerPort; holderId?: string;
  holderVersion?: number;
  graceMs?: number; maxArmMs?: number; leaseTtlMs?: number;
  policy?: { activeSlotVisibility?: 'diagnostic-only'; catchUpOnAssistantEnable?: boolean };
  log?: (code: string, detail: unknown) => void;
  reporter?: Pick<ErrorReporter, 'record'>;
  onInterrupted?: (required: { runs: RoutineRun[] }, optional: Record<string, never>) => Promise<void>;
}

export type ResolvedServiceOptions = Required<Omit<RoutineServiceOptions, 'holderId' | 'holderVersion' | 'reporter' | 'maxConcurrentRuns' | 'maxConcurrentRunsByKind' | 'routineToolContentPolicies'>> & {
  holderId: string | undefined;
};

/** The scheduler supplies safe copy and a class label. Keep the reference intact: a second
 * redaction pass can mistake its digits for a payment card.
 *
 * The scheduler used to redact again in its default `log` sink. Even when callers pass a constant
 * code and an already-described detail, both would still go through the shared redactor, since an
 * injected caller may pass anything. */
function defaultRoutineLog(): NonNullable<RoutineServiceOptions['log']> {
  const { error: writeError } = createConsoleLogger({ prefix: '[@jini-ai/daemon]' });
  return (message, detail) => {
    const meta = typeof detail === 'string' ? { label: detail } : { detail };
    writeError({ message }, { meta });
  };
}

/** Destructuring-default semantics: `undefined` falls back, everything else (including `null`) passes through; the fallback is only evaluated when used. */
function resolveClockOptions({
  now = Date.now, monotonicNow = () => performance.now(), newId = randomUUID,
  timers = createTimeoutScheduler({}, {}),
}: RoutineServiceOptions) {
  return { now, monotonicNow, newId, timers };
}

export function resolveServiceOptions(options: RoutineServiceOptions): ResolvedServiceOptions {
  const {
    holderId, graceMs = DEFAULT_ROUTINE_GRACE_MS, maxArmMs = 300_000, leaseTtlMs = 90_000,
    policy = {}, log = defaultRoutineLog(), onInterrupted = async () => {},
  } = options;
  return { ...resolveClockOptions(options), holderId, graceMs, maxArmMs, leaseTtlMs, policy, log, onInterrupted };
}

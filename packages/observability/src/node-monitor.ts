import { orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';

/** Poll from a separate process so that an app that exits or stalls can still raise an alert. */
export type HealthAlert =
  | { readonly kind: 'app_down' }
  | { readonly kind: 'error_jump'; readonly current: number; readonly previous: number }
  | { readonly kind: 'lost_records'; readonly count: number };

export interface HealthSignals {
  /** Equal, adjacent windows ending at the time the monitor supplied. */
  readonly errors?: { readonly current: number; readonly previous: number };
  /** Process count or persistent count. Use one source to avoid counting the same loss twice. */
  readonly lostRecords?: number;
}

type WithSignal = { readonly signal: AbortSignal };
export type HealthProbe = (input: WithSignal) => boolean | Promise<boolean>;

export interface HealthMonitorPorts {
  readonly probe: HealthProbe;
  readonly readSignals?: (input: WithSignal & { readonly until: number; readonly windowMs: number }) => Promise<HealthSignals>;
  readonly alert: (input: WithSignal & { readonly alert: HealthAlert }) => Promise<void>;
}

export interface HealthMonitorOptions {
  readonly timeoutMs?: number;
  readonly windowMs?: number;
  readonly minimumErrors?: number;
  readonly errorRatio?: number;
  readonly now?: () => number;
}

function positive(value: number, setting: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new RangeError(`${setting} must be a positive integer up to 2147483647.`);
  }
  return value;
}

async function deadline<T>(timeoutMs: number, work: (input: WithSignal) => T | Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Health operation timed out.'));
    }, timeoutMs);
  });
  // The deadline also covers ports that fail to honor cancellation.
  try { return await Promise.race([Promise.resolve().then(() => work({ signal: controller.signal })), expired]); }
  finally { clearTimeout(timer); }
}

export async function checkHealthProbe(probe: HealthProbe, timeoutMs = 5_000): Promise<boolean> {
  return orFallback({
    work: async () => await deadline(timeoutMs, probe) === true,
    fallback: false, step: 'Probe application health',
  }, { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
}

/** The existing liveness endpoint. Do not follow redirects to login pages or other services. */
export function httpHealthProbe({ url, fetch: request = globalThis.fetch }: {
  readonly url: URL;
  readonly fetch?: typeof fetch;
}): HealthProbe {
  return async ({ signal }) => {
    const response = await request(url, { signal, redirect: 'error', cache: 'no-store' });
    // A generic HTTP success from a proxy is not a liveness response.
    if (response.status !== 200 || response.headers.get('content-type')?.startsWith('application/json') !== true) {
      await response.body?.cancel();
      return false;
    }
    const body = await response.json() as { ok?: unknown; version?: unknown } | null;
    return body?.ok === true && typeof body.version === 'string';
  };
}

function incident<Detail extends HealthAlert['kind']>() {
  let active = false;
  return async (alert: Extract<HealthAlert, { kind: Detail }> | undefined, send: (alert: HealthAlert) => Promise<void>) => {
    // Record delivery only after the host confirms it so a missed notification can be retried.
    if (alert !== undefined && !active) await send(alert);
    active = alert !== undefined;
  };
}

function lossCounter() {
  let previous: number | undefined;
  return async (current: number | undefined, send: (alert: HealthAlert) => Promise<void>) => {
    if (current === undefined || !Number.isSafeInteger(current) || current < 0) return;
    // A restart or clear resets the counter. Keep the first sample as a baseline.
    const count = current - (previous ?? current);
    if (count > 0) await send({ kind: 'lost_records', count });
    previous = current;
  };
}

function errorJump(errors: HealthSignals['errors'], minimum: number, ratio: number): Extract<HealthAlert, { kind: 'error_jump' }> | undefined {
  if (errors === undefined || errors.current < minimum || errors.current < Math.max(1, errors.previous) * ratio) return undefined;
  return { kind: 'error_jump', ...errors };
}

/** Call poll on the external host's schedule. Overlapping polls share one sample and delivery. */
export function createHealthMonitor(ports: HealthMonitorPorts, options: HealthMonitorOptions = {}) {
  const timeout = positive(options.timeoutMs ?? 5_000, 'timeoutMs');
  const windowMs = positive(options.windowMs ?? 300_000, 'windowMs');
  const minimum = positive(options.minimumErrors ?? 10, 'minimumErrors');
  const ratio = positive(options.errorRatio ?? 3, 'errorRatio');
  const now = options.now ?? Date.now;
  const down = incident<'app_down'>();
  const jump = incident<'error_jump'>();
  const loss = lossCounter();
  const send = (alert: HealthAlert) => deadline(timeout, input => ports.alert({ ...input, alert }));

  async function poll() {
    const healthy = await checkHealthProbe(ports.probe, timeout);
    const delivery = down(healthy ? undefined : { kind: 'app_down' }, send);
    const sample = readSignals();
    // An unavailable telemetry source or failed alert delivery must not suppress the other alerts.
    const outcomes = await Promise.allSettled([delivery, sample]);
    const failures = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
    if (failures.length > 0) throw new AggregateError(failures, 'Health monitor poll failed.');
    return { healthy };
  }

  async function readSignals(): Promise<void> {
    if (ports.readSignals === undefined) return;
    const read = ports.readSignals;
    const signals = await deadline(timeout, input => read({ ...input, until: now(), windowMs }));
    // Missing counts describe an unavailable sample and cannot clear a delivered alert.
    const spike = signals.errors === undefined ? undefined : jump(errorJump(signals.errors, minimum, ratio), send);
    const lost = loss(signals.lostRecords, send);
    // Wait for both deliveries before a retry can open another poll.
    const results = await Promise.allSettled([spike, lost]);
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length > 0) throw new AggregateError(failures, 'Health alert delivery failed.');
  }

  let pending: ReturnType<typeof poll> | undefined;
  return { poll: () => pending ??= poll().finally(() => { pending = undefined; }) };
}

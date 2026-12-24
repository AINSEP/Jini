import { AsyncLocalStorage } from "node:async_hooks";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";

export type TelemetryTestSignal = "error" | "span" | "analytics" | "metric";
export interface TelemetryTestResult {
  /** Local provider acceptance, not confirmation of remote delivery. Consent can refuse analytics. */
  providers: { providerId: string; signals: TelemetryTestSignal[] }[];
}
export interface TelemetryTestProbe {
  accepted(required: { providerId: string; method: string; input: unknown; supportsMetric?: boolean | undefined }, optional?: AdmissionOptions): void;
  send(required: { tracker: Tracker; error: Error; userId: string }, optional?: Record<string, never>): Promise<TelemetryTestResult>;
}

interface AdmissionOptions {
  /** Omit only when the host has already observed a successful, current admission. */
  readonly result?: unknown;
  readonly isCurrent?: () => boolean;
}

interface ProbeOptions {
  readonly scheduleDeadline?: (required: { expire: () => void }, optional?: Record<string, never>) => () => void;
}

interface ProbeScope {
  open: boolean;
  readonly receipts: Map<string, Set<TelemetryTestSignal>>;
  readonly pending: Set<Promise<void>>;
}

/** The fixed name the telemetry self-test uses for its error operation, span and metric. */
const TELEMETRY_TEST_NAME = "telemetry.test";

/** Recognize only the fixed diagnostic signals; incidental work in the same scope is ignored. */
function testSignal({ method, input }: { method: string; input: { name?: string; context?: { operation?: string } } }): TelemetryTestSignal | undefined {
  if (method === "reportError" && input.context?.operation === TELEMETRY_TEST_NAME) return "error";
  if (method === "trackOperation" && input.name === TELEMETRY_TEST_NAME) return "span";
  if (method === "metric" && input.name === TELEMETRY_TEST_NAME) return "metric";
  if (method === "capture" && input.name === "telemetry_test") return "analytics";
  return undefined;
}

function recordAdmission(
  { scope, providerId, signal, result }: { scope: ProbeScope; providerId: string; signal: TelemetryTestSignal; result: unknown },
  optional: AdmissionOptions,
): void {
  if (!scope.open || result === false) return;
  try {
    if (Object.hasOwn(optional, 'result') && !validAdmission({ signal, result })) return;
    if (optional.isCurrent?.() === false) return;
  }
  catch { return; }
  const signals = scope.receipts.get(providerId) ?? new Set<TelemetryTestSignal>();
  signals.add(signal);
  scope.receipts.set(providerId, signals);
}

function validAdmission({ signal, result }: { signal: TelemetryTestSignal; result: unknown }): boolean {
  if (signal !== 'span') return result === undefined || result === true;
  if (typeof result !== 'object' || result === null) return false;
  return 'run' in result && typeof result.run === 'function' && 'end' in result && typeof result.end === 'function';
}

function observeAdmission(
  { scope, providerId, signal }: { scope: ProbeScope; providerId: string; signal: TelemetryTestSignal },
  optional: AdmissionOptions,
): void {
  const { result } = optional;
  const accept = (value: unknown): void => recordAdmission({ scope, providerId, signal, result: value }, optional);
  try {
    if (typeof (result as PromiseLike<unknown> | null)?.then !== 'function') { accept(result); return; }
    const pending = Promise.resolve(result).then(accept, () => undefined);
    scope.pending.add(pending);
    void pending.then(() => scope.pending.delete(pending));
  } catch { /* A malformed admission has no receipt. */ }
}

const DEFAULT_PROBE_DEADLINE_MS = 1_000;
function scheduleProbeDeadline({ expire }: { expire: () => void }): () => void {
  const timer = setTimeout(expire, DEFAULT_PROBE_DEADLINE_MS);
  return () => clearTimeout(timer);
}

async function sendProbe(
  // `sample` is the made-up error the caller wants sent: nothing was caught here.
  { tracker, error: sample, userId, scope }: Parameters<TelemetryTestProbe['send']>[0] & { scope: ProbeScope },
  { scheduleDeadline = scheduleProbeDeadline }: ProbeOptions,
): Promise<TelemetryTestResult> {
  let cancel = (): void => {};
  const deadline = new Promise<void>(resolve => { cancel = scheduleDeadline({ expire: resolve }); });
  try {
    const dispatch = tracker.trace({ name: TELEMETRY_TEST_NAME, run: async () => {
      tracker.metric({ name: TELEMETRY_TEST_NAME, value: 1 }, { kind: "counter" });
      tracker.error({ error: sample }, { context: { operation: TELEMETRY_TEST_NAME } });
      await tracker.capture({ name: "telemetry_test", userId });
    } });
    // Only this explicit probe waits. A sleeping provider cannot delay the snapshot past the deadline.
    await Promise.race([deadline, dispatch.then(async () => {
      while (scope.open && scope.pending.size > 0) await Promise.all(scope.pending);
    })]);
    return { providers: [...scope.receipts].map(([providerId, signals]) => ({ providerId, signals: [...signals] })) };
  } finally {
    scope.open = false;
    scope.pending.clear();
    scope.receipts.clear();
    cancel();
  }
}

/** Tests the same facade applications use; an async scope isolates simultaneous admin actions. */
export function createTelemetryTestProbe(_required: Record<string, never>, optional: ProbeOptions = {}): TelemetryTestProbe {
  const active = new AsyncLocalStorage<ProbeScope>();
  return {
    accepted({ providerId, method, input, supportsMetric }, admission = {}): void {
      const scope = active.getStore();
      if (!scope?.open || !input || typeof input !== "object") return;
      const signal = testSignal({ method, input: input as { name?: string; context?: { operation?: string } } });
      if (!signal || (signal === "metric" && supportsMetric !== true)) return;
      observeAdmission({ scope, providerId, signal }, admission);
    },
    send(required): Promise<TelemetryTestResult> {
      const scope: ProbeScope = { open: true, receipts: new Map(), pending: new Set() };
      return active.run(scope, () => sendProbe({ ...required, scope }, optional));
    },
  };
}

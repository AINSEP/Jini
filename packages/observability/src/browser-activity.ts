/** Browser activity shared by the page recorder, browser port and same-origin ingress. */
import { settleTracker } from '@jini-ai/core/errors/idioms';
import { exportSafeName, exportSafeRoute } from '@jini-ai/core/redaction';
const kinds = ['click', 'page', 'request', 'tool'] as const;
type ActivityKind = typeof kinds[number];

export type BrowserActivityLabels = Readonly<Partial<Record<ActivityKind, readonly string[]>>>;
export interface BrowserActivityStep {
  readonly kind: ActivityKind;
  readonly label: string;
  readonly ageMs: number;
}

const MAX_STEPS = 12;
const MAX_AGE_MS = 60_000;
function safeActivityLabel(kind: ActivityKind, value: string): boolean {
  if (value.length > 64) return false;
  if (kind === 'page' || kind === 'request') {
    // Use the shared route policy and reject embedded or protocol-relative addresses as well.
    return !value.includes('//') && exportSafeRoute(value) === value;
  }
  if (kind === 'tool') return value.split('/').every(segment => exportSafeName(segment) === segment);
  return exportSafeName(value) === value;
}

export function activityLabels(labels: BrowserActivityLabels = {}): (kind: ActivityKind, label: string) => boolean {
  const allowed = new Map(kinds.map(kind => [kind, new Set(labels[kind]?.filter(value => safeActivityLabel(kind, value)))]));
  return (kind, label) => allowed.get(kind)?.has(label) ?? false;
}

function knownKind(value: unknown): value is ActivityKind {
  return kinds.some(kind => kind === value);
}

function admittedStep(value: unknown, allows: ReturnType<typeof activityLabels>): BrowserActivityStep | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, label, ageMs } = value as Partial<BrowserActivityStep>;
  // Ingress trusts its own catalog, and copies only these fields from an event.
  if (!knownKind(kind) || typeof label !== 'string' || !allows(kind, label)) return undefined;
  if (typeof ageMs !== 'number' || !Number.isFinite(ageMs) || ageMs < 0 || ageMs > MAX_AGE_MS) return undefined;
  return { kind, label, ageMs: Math.round(ageMs) };
}

export function admittedActivity(value: unknown, allows: ReturnType<typeof activityLabels>): BrowserActivityStep[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_STEPS).flatMap(step => admittedStep(step, allows) ?? []);
}

export interface BrowserActivity {
  /** Returns whether the event belongs to the code-owned catalog. */
  record(step: Pick<BrowserActivityStep, 'kind' | 'label'>): boolean;
  subscribe(listener: (step: Pick<BrowserActivityStep, 'kind' | 'label'>) => void): () => void;
  /** Newest bounded steps in recording order. Takes a detached snapshot. */
  snapshot(): readonly BrowserActivityStep[];
}

/** Create one trail per page. Supply only code-owned control names, route templates and tool names.
 * No targets, query values, DOM content or arguments are collected. */
export function createBrowserActivity({ labels }: { labels: BrowserActivityLabels }, { now = () => performance.now() } = {}): BrowserActivity {
  const allows = activityLabels(labels);
  const steps: (Pick<BrowserActivityStep, 'kind' | 'label'> & { at: number })[] = [];
  const listeners = new Set<Parameters<BrowserActivity['subscribe']>[0]>();
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    record: ({ kind, label }) => {
      if (!allows(kind, label)) return false;
      // Keep bounded storage even when the page is busy and never reports errors.
      if (steps.length === MAX_STEPS) steps.shift();
      steps.push({ kind, label, at: now() });
      // A diagnostic listener cannot interfere with a click or a request that the page is tracking.
      for (const listener of listeners) settleTracker({ end: () => listener({ kind, label }) });
      return true;
    },
    snapshot: () => {
      const at = now();
      return steps.flatMap(({ kind, label, at: started }) => {
        const ageMs = Math.max(0, Math.round(at - started));
        return ageMs <= MAX_AGE_MS ? { kind, label, ageMs } : [];
      });
    },
  };
}

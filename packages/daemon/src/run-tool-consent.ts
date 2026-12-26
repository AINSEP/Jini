import type { RunPlan } from '@jini-ai/core/contracts/agents';

const withoutPersonalToolsAction = {
  id: 'continue-without-personal-tools',
  label: 'Continue without personal tools',
} as const;
const withoutPersonalTools = { nativeCapabilities: { userMcp: false } } as const;

/** Fresh host-gated authority and the revision of its addressed raw permissions layer. */
export interface RunToolConsentSnapshot {
  readonly permissions: { readonly enabled: boolean; readonly capabilities: Readonly<Record<string, boolean>> };
  readonly revisionSeq: number;
  readonly allowed: boolean;
  readonly reason?: string;
}

export type RunToolConsentResult = { status: 'allowed' | 'cancelled' } |
  { status: 'blocked'; reason?: string } | { status: 'alternative'; agentId: string } |
  { status: 'withoutPersonalTools'; runOverride: typeof withoutPersonalTools };

/** Ports bind the live run, principal and site in host closures, never in browser input. */
export interface RunToolConsentPorts {
  readonly agentId: string;
  readonly keys: readonly string[];
  /** Caller has already qualified alternatives as installed, signed-in or unknown, and RUN. */
  readonly alternatives?: readonly string[];
  readonly readFresh: () => Promise<RunToolConsentSnapshot>;
  readonly isLive: () => boolean | Promise<boolean>;
  /** Replan with the supplied per-run override merged into the selected agent's current policy. */
  readonly planWithoutPersonalTools?: (input: { snapshot: RunToolConsentSnapshot; runOverride: typeof withoutPersonalTools }) => RunPlan | Promise<RunPlan>;
  /** Render continueAction as a separate button and return its id only when it was pressed. */
  readonly ask: (required: { snapshot: RunToolConsentSnapshot; stale: boolean; continueAction?: typeof withoutPersonalToolsAction }) => Promise<{ confirmed: boolean; choice?: string }>;
  /** false means the existing settings writer rejected a stale revision; other failures throw. */
  readonly allowSelected: (required: { agentId: string; keys: readonly string[]; expectedRevisionSeq: number }) => Promise<boolean>;
}

function detachSnapshot(value: RunToolConsentSnapshot): RunToolConsentSnapshot {
  return { ...value, permissions: { enabled: value.permissions.enabled, capabilities: { ...value.permissions.capabilities } } };
}

function sameConsentSnapshot(left: RunToolConsentSnapshot, right: RunToolConsentSnapshot): boolean {
  if (left.revisionSeq !== right.revisionSeq || left.permissions.enabled !== right.permissions.enabled) return false;
  const keys = new Set([...Object.keys(left.permissions.capabilities), ...Object.keys(right.permissions.capabilities)]);
  return [...keys].every(key => left.permissions.capabilities[key] === right.permissions.capabilities[key]);
}

function blocked(snapshot: RunToolConsentSnapshot): RunToolConsentResult {
  return { status: 'blocked', ...(snapshot.reason === undefined ? {} : { reason: snapshot.reason }) };
}

/** Ask through the existing human exchange, then recheck authority, run life and settings CAS.
 * A stale click opens a fresh card; it never authorizes a changed grant. No credentials or spawn
 * are created here. Errors from authority reads and writes propagate without being called success.
 * @complexity O(k) per human decision for fixed permission keys; two snapshot reads and one CAS
 * write per accepted card, with no polling or new persistence.
 */
export async function requestRunToolConsent(required: RunToolConsentPorts, _optional = {}): Promise<RunToolConsentResult> {
  const keys = [...required.keys];
  let stale = false;
  while (await required.isLive()) {
    const preview = detachSnapshot(await required.readFresh());
    if (!preview.allowed) return blocked(preview);
    const result = await consentAttempt({ ports: required, preview, stale, keys });
    if (result.status !== 'stale') return result;
    stale = true;
  }
  return { status: 'cancelled' };
}

/** Revalidation stays beside the write, so neither a stale click nor a terminal run can grant. */
async function consentAttempt({ ports, preview, stale, keys }: {
  ports: RunToolConsentPorts; preview: RunToolConsentSnapshot; stale: boolean; keys: readonly string[];
}): Promise<RunToolConsentResult | { status: 'stale' }> {
  if (!(await ports.isLive())) return { status: 'cancelled' };
  const canContinue = await canRunWithoutPersonalTools({ ports, keys, snapshot: preview });
  if (ports.planWithoutPersonalTools && !(await ports.isLive())) return { status: 'cancelled' };
  const answer = await ports.ask({ snapshot: preview, stale, ...(canContinue ? { continueAction: withoutPersonalToolsAction } : {}) });
  if (!answer.confirmed || !(await ports.isLive())) return { status: 'cancelled' };
  if (answer.choice === withoutPersonalToolsAction.id) {
    return canContinue ? continueWithoutPersonalTools({ ports, preview, keys }) : { status: 'cancelled' };
  }
  if (answer.choice !== undefined) return alternativeResult({ choice: answer.choice, alternatives: ports.alternatives ?? [] });
  return writePermissionGrant({ ports, preview, keys });
}

async function writePermissionGrant({ ports, preview, keys }: {
  ports: RunToolConsentPorts; preview: RunToolConsentSnapshot; keys: readonly string[];
}): Promise<RunToolConsentResult | { status: 'stale' }> {
  const current = await ports.readFresh();
  if (!current.allowed) return blocked(current);
  if (!sameConsentSnapshot(preview, current)) return { status: 'stale' };
  if (!(await ports.isLive())) return { status: 'cancelled' };
  const saved = await ports.allowSelected({ agentId: ports.agentId, keys, expectedRevisionSeq: current.revisionSeq });
  return saved ? { status: 'allowed' } : { status: 'stale' };
}

async function canRunWithoutPersonalTools({ ports, keys, snapshot }: {
  ports: RunToolConsentPorts; keys: readonly string[]; snapshot: RunToolConsentSnapshot;
}): Promise<boolean> {
  if (!ports.planWithoutPersonalTools || !keys.includes('userMcp')) return false;
  const plan = await ports.planWithoutPersonalTools({ snapshot, runOverride: { nativeCapabilities: { userMcp: false } } });
  return plan.verdict === 'RUN' && !plan.loadsOwn;
}

async function continueWithoutPersonalTools({ ports, preview, keys }: {
  ports: RunToolConsentPorts; preview: RunToolConsentSnapshot; keys: readonly string[];
}): Promise<RunToolConsentResult | { status: 'stale' }> {
  const snapshot = await ports.readFresh();
  if (!snapshot.allowed) return blocked(snapshot);
  if (!sameConsentSnapshot(preview, snapshot)) return { status: 'stale' };
  if (!(await canRunWithoutPersonalTools({ ports, keys, snapshot }))) return { status: 'stale' };
  if (!(await ports.isLive())) return { status: 'cancelled' };
  return { status: 'withoutPersonalTools', runOverride: { nativeCapabilities: { userMcp: false } } };
}

function alternativeResult({ choice, alternatives }: { choice: string; alternatives: readonly string[] }): RunToolConsentResult {
  return alternatives.includes(choice) ? { status: 'alternative', agentId: choice } : { status: 'cancelled' };
}

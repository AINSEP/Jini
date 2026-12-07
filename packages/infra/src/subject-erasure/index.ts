import type { Clock } from '@jini-ai/core/primitives';

/** Host-resolved opaque identity. The same subject must always resolve to the same pair. */
export interface SubjectRef {
  readonly scope: string;
  readonly id: string;
}

export interface ErasureLocator {
  readonly requestId: string;
  readonly subject: SubjectRef;
}

export interface ErasureStep {
  readonly id: string;
  readonly version: number;
}

export interface ErasureParticipant extends ErasureStep {
  /** Complete only after verification. Replaying this key must be safe, including after a lost checkpoint. */
  run(input: ErasureLocator & { readonly idempotencyKey: string }): Promise<'completed' | 'pending'>;
}

export interface ErasureReceipt {
  readonly requestId: string;
  readonly completedAtMs: number;
  readonly completedStepIds: readonly string[];
}

export type ErasureStatus =
  | { readonly state: 'pending' | 'blocked'; readonly requestId: string;
      readonly completedStepIds: readonly string[]; readonly nextStep: ErasureStep }
  | { readonly state: 'completed'; readonly receipt: ErasureReceipt };

/** Starts at revision zero. Each committed revision accounts for exactly one completed step. */
export interface ErasureRecord {
  readonly locator: ErasureLocator;
  readonly steps: readonly ErasureStep[];
  readonly revision: number;
  readonly receipt: ErasureReceipt | null;
}

export interface ErasureRepo {
  /** Commit the ordered steps and processing block together. Replay the original row on an exact
   * binding match, or return null on a request ID bound to any other subject, without changing either. */
  intake(input: { locator: ErasureLocator; steps: readonly ErasureStep[] }): Promise<ErasureRecord | null>;
  /** Read by the full locator. An inaccessible row must be indistinguishable from an absent row. */
  read(locator: ErasureLocator): Promise<ErasureRecord | null>;
  /** One page of unfinished requests in stable request ID order for this scope. Hosts pass a positive
   * safe integer limit and continue strictly after the cursor from the previous page. */
  scanUnfinished(input: { scope: string; limit: number; afterRequestId?: string }): Promise<readonly ErasureLocator[]>;
  /** Atomically match locator and revision on a nonterminal row, advance one revision, and store
   * the receipt on the final advance. Return null if the write lost the comparison. */
  checkpoint(input: { locator: ErasureLocator; expectedRevision: number; receipt: ErasureReceipt | null }): Promise<ErasureRecord | null>;
}

export interface SubjectErasure {
  request(locator: ErasureLocator): Promise<ErasureStatus>;
  resume(locator: ErasureLocator): Promise<ErasureStatus | null>;
  status(locator: ErasureLocator): Promise<ErasureStatus | null>;
}

interface SubjectErasureDeps {
  readonly participants: readonly ErasureParticipant[];
  readonly repo: ErasureRepo;
  /** Serialize all workers on the scope/subject pair without opening a transaction around run. */
  readonly withSubjectLane: <T>(input: { subject: SubjectRef; run: () => Promise<T> }) => Promise<T>;
  readonly clock: Clock;
}

const errorCopy = {
  'empty-participants': 'Register at least one subject erasure participant.',
  'invalid-participant': 'Erasure participants need a nonblank ID and a positive integer version.',
  'duplicate-participant': 'Register each subject erasure participant ID only once.',
  'request-conflict': 'The request ID cannot be used for this subject.',
  'invalid-ledger-progress': 'The erasure ledger has no next step and no committed receipt.',
} as const;

export class SubjectErasureError extends Error {
  constructor(readonly code: keyof typeof errorCopy) {
    super(errorCopy[code]);
    this.name = 'SubjectErasureError';
  }
}

function copyStep({ id, version }: ErasureStep): ErasureStep {
  return { id, version };
}

function compileParticipants(participants: readonly ErasureParticipant[]): ReadonlyMap<string, ErasureParticipant> {
  if (participants.length === 0) throw new SubjectErasureError('empty-participants');
  const byId = new Map<string, ErasureParticipant>();
  for (const participant of participants) {
    const { id, version } = participant;
    if (!id.trim() || !Number.isSafeInteger(version) || version < 1) throw new SubjectErasureError('invalid-participant');
    if (byId.has(id)) throw new SubjectErasureError('duplicate-participant');
    byId.set(id, { id, version, run: participant.run.bind(participant) });
  }
  return byId;
}

type ProgressDeps = Pick<SubjectErasureDeps, 'repo' | 'clock'> & {
  byId: ReadonlyMap<string, ErasureParticipant>;
};

function nextStep(record: ErasureRecord): ErasureStep {
  const step = record.steps[record.revision];
  if (!step) throw new SubjectErasureError('invalid-ledger-progress');
  return step;
}

function findParticipant(byId: ProgressDeps['byId'], step: ErasureStep): ErasureParticipant | undefined {
  const participant = byId.get(step.id);
  return participant?.version === step.version ? participant : undefined;
}

function toStatus(record: ErasureRecord, byId: ProgressDeps['byId']): ErasureStatus {
  if (record.receipt) {
    const { requestId, completedAtMs, completedStepIds } = record.receipt;
    return { state: 'completed', receipt: { requestId, completedAtMs, completedStepIds: [...completedStepIds] } };
  }
  const step = nextStep(record);
  return {
    state: findParticipant(byId, step) ? 'pending' : 'blocked',
    requestId: record.locator.requestId,
    completedStepIds: record.steps.slice(0, record.revision).map(({ id }) => id),
    nextStep: copyStep(step),
  };
}

function makeReceipt(record: ErasureRecord, clock: Clock): ErasureReceipt | null {
  if (record.revision + 1 !== record.steps.length) return null;
  return {
    requestId: record.locator.requestId, completedAtMs: clock.nowMs(),
    completedStepIds: record.steps.map(({ id }) => id),
  };
}

async function readStatus(deps: ProgressDeps, locator: ErasureLocator): Promise<ErasureStatus | null> {
  const record = await deps.repo.read(locator);
  return record ? toStatus(record, deps.byId) : null;
}

async function resumeOne(deps: ProgressDeps, locator: ErasureLocator): Promise<ErasureStatus | null> {
  // Read under the lane so a queued worker never runs a step from a superseded snapshot.
  const record = await deps.repo.read(locator);
  if (!record) return null;
  if (record.receipt) return toStatus(record, deps.byId);
  const step = nextStep(record);
  const participant = findParticipant(deps.byId, step);
  if (!participant) return toStatus(record, deps.byId);

  // Tuple encoding avoids delimiter collisions and preserves the key across process restarts.
  const { requestId, subject: { scope, id } } = locator;
  const idempotencyKey = JSON.stringify([scope, requestId, step.id, step.version]);
  const result = await participant.run({ requestId, subject: { scope, id }, idempotencyKey });
  if (result !== 'completed') return toStatus(record, deps.byId);

  const updated = await deps.repo.checkpoint({
    locator, expectedRevision: record.revision, receipt: makeReceipt(record, deps.clock),
  });
  // Never expose a speculative receipt when a competing checkpoint won.
  return updated ? toStatus(updated, deps.byId) : readStatus(deps, locator);
}

/** Coordinate authorized, scoped requests over host-owned persistence and effects. Starts no background work. */
export function createSubjectErasure({ participants, repo, withSubjectLane, clock }: SubjectErasureDeps): SubjectErasure {
  const byId = compileParticipants(participants);
  const deps = { repo, clock, byId };
  return {
    async request(locator) {
      const record = await repo.intake({ locator, steps: Array.from(byId.values(), copyStep) });
      if (!record) throw new SubjectErasureError('request-conflict');
      return toStatus(record, byId);
    },
    resume({ requestId, subject: { scope, id } }) {
      const locator = { requestId, subject: { scope, id } };
      return withSubjectLane({ subject: locator.subject, run: () => resumeOne(deps, locator) });
    },
    status: locator => readStatus(deps, locator),
  };
}

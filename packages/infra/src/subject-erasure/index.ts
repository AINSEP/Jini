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

export interface ErasureSuppressionEvidence {
  readonly identifierDigest: string;
  readonly keyVersion: string;
  readonly purpose: string;
  readonly topic: string;
  readonly reason: string;
}

export interface ErasureProgress {
  readonly status: 'pending' | 'completed' | 'failed';
  readonly removedCount: number;
  readonly keptSuppression?: readonly ErasureSuppressionEvidence[];
}

export interface ErasureParticipantCheckpoint extends ErasureProgress, ErasureStep {}

type ParticipantInput = ErasureLocator & { readonly idempotencyKey: string };

export interface ErasureParticipant extends ErasureStep {
  /** Complete only after verification. Replaying this key must be safe, including after a lost checkpoint. */
  run(input: ParticipantInput): Promise<'completed' | 'pending'>;
}

/** Report cumulative counts and retained evidence while effects remain safe to replay. */
export interface ErasureProgressParticipant extends ErasureStep {
  runWithProgress(input: ParticipantInput): Promise<ErasureProgress>;
  readonly allowSuppressionEvidence?: boolean;
}

type RegisteredParticipant = ErasureParticipant | ErasureProgressParticipant;

export interface ErasureReceipt {
  readonly requestId: string;
  readonly completedAtMs: number;
  readonly completedStepIds: readonly string[];
}

export type ErasureStatus = { readonly checkpoints?: readonly ErasureParticipantCheckpoint[] } & (
  | { readonly state: 'pending' | 'blocked'; readonly requestId: string;
      readonly completedStepIds: readonly string[]; readonly nextStep: ErasureStep }
  | { readonly state: 'completed'; readonly receipt: ErasureReceipt });

/** Starts at revision zero. Each committed revision accounts for exactly one completed step. */
export interface ErasureRecord {
  readonly locator: ErasureLocator;
  readonly steps: readonly ErasureStep[];
  readonly revision: number;
  readonly receipt: ErasureReceipt | null;
  readonly checkpoints?: readonly ErasureParticipantCheckpoint[];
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
  /** Atomically compare the revision and replace the current step's progress. Advance the
   * revision only for completed progress and commit the terminal receipt on that same write.
   * The coordinator calls this while holding the subject lane. */
  checkpointParticipant?(input: {
    locator: ErasureLocator;
    expectedRevision: number;
    progress: ErasureParticipantCheckpoint;
    receipt: ErasureReceipt | null;
  }): Promise<ErasureRecord | null>;
}

export interface SubjectErasure {
  request(locator: ErasureLocator): Promise<ErasureStatus>;
  resume(locator: ErasureLocator): Promise<ErasureStatus | null>;
  status(locator: ErasureLocator): Promise<ErasureStatus | null>;
}

interface SubjectErasureDeps {
  readonly participants: readonly RegisteredParticipant[];
  readonly repo: ErasureRepo;
  /** Serialize all workers on the scope/subject pair without opening a transaction around run. */
  readonly withSubjectLane: <T>(input: { subject: SubjectRef; run: () => Promise<T> }) => Promise<T>;
  readonly clock: Clock;
}

const errorCopy = {
  'progress-repo-required': 'Participant progress requires a repository that persists participant checkpoints.',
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

function compileParticipants(participants: readonly RegisteredParticipant[]): ReadonlyMap<string, RegisteredParticipant> {
  if (participants.length === 0) throw new SubjectErasureError('empty-participants');
  const byId = new Map<string, RegisteredParticipant>();
  for (const participant of participants) {
    const { id, version } = participant;
    if (!id.trim() || !Number.isSafeInteger(version) || version < 1) throw new SubjectErasureError('invalid-participant');
    if (byId.has(id)) throw new SubjectErasureError('duplicate-participant');
    byId.set(id, bindParticipant(participant));
  }
  return byId;
}

function bindParticipant(participant: RegisteredParticipant): RegisteredParticipant {
  // Bind methods before storing them so participant instances retain their receiver.
  if ('runWithProgress' in participant) return {
    ...copyStep(participant),
    runWithProgress: participant.runWithProgress.bind(participant),
    ...(participant.allowSuppressionEvidence === undefined ? {} : { allowSuppressionEvidence: participant.allowSuppressionEvidence }),
  };
  return { ...copyStep(participant), run: participant.run.bind(participant) };
}

type ProgressDeps = Pick<SubjectErasureDeps, 'repo' | 'clock'> & {
  byId: ReadonlyMap<string, RegisteredParticipant>;
};

function nextStep(record: ErasureRecord): ErasureStep {
  const step = record.steps[record.revision];
  if (!step) throw new SubjectErasureError('invalid-ledger-progress');
  return step;
}

function findParticipant(byId: ProgressDeps['byId'], step: ErasureStep): RegisteredParticipant | undefined {
  const participant = byId.get(step.id);
  return participant?.version === step.version ? participant : undefined;
}

function toStatus(record: ErasureRecord, byId: ProgressDeps['byId']): ErasureStatus {
  const progress = record.checkpoints ? { checkpoints: structuredClone(record.checkpoints) } : {};
  if (record.receipt) {
    const { requestId, completedAtMs, completedStepIds } = record.receipt;
    return { ...progress, state: 'completed', receipt: { requestId, completedAtMs, completedStepIds: [...completedStepIds] } };
  }
  const step = nextStep(record);
  return {
    ...progress,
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
  const input = { requestId, subject: { scope, id }, idempotencyKey };
  // Existing participants keep their completed-only checkpoint contract.
  if ('runWithProgress' in participant) return resumeWithProgress({ deps, record, participant, input });
  const result = await participant.run(input);
  if (result !== 'completed') return toStatus(record, deps.byId);

  const updated = await deps.repo.checkpoint({
    locator, expectedRevision: record.revision, receipt: makeReceipt(record, deps.clock),
  });
  // Never expose a speculative receipt when a competing checkpoint won.
  return updated ? toStatus(updated, deps.byId) : readStatus(deps, locator);
}

function validProgress(result: ErasureProgress, priorCount: number): boolean {
  return ['pending', 'completed'].includes(result.status)
    && Number.isSafeInteger(result.removedCount) && result.removedCount >= priorCount;
}

function evidenceKey({ identifierDigest, keyVersion, purpose, topic, reason }: ErasureSuppressionEvidence): string {
  return JSON.stringify([identifierDigest, keyVersion, purpose, topic, reason]);
}

function copyEvidence(evidence: ErasureSuppressionEvidence): ErasureSuppressionEvidence {
  const { identifierDigest, keyVersion, purpose, topic, reason } = evidence;
  // Store only the evidence contract fields and fail closed on malformed participant output.
  if (![identifierDigest, keyVersion, purpose, topic, reason].every(value => typeof value === 'string' && value.length > 0)) {
    throw new TypeError('Invalid erasure suppression evidence.');
  }
  return { identifierDigest, keyVersion, purpose, topic, reason };
}

async function collectProgress(
  participant: ErasureProgressParticipant,
  input: ParticipantInput,
  previous: ErasureParticipantCheckpoint | undefined,
): Promise<ErasureParticipantCheckpoint> {
  const step = copyStep(participant);
  const removedCount = previous?.removedCount ?? 0;
  const keptSuppression = previous?.keptSuppression ?? [];
  const failed = { ...step, status: 'failed', removedCount, keptSuppression } as const;
  try {
    const result = await participant.runWithProgress(input);
    const supplied = (result.keptSuppression ?? []).map(copyEvidence);
    // Losing counts or admitting new evidence in a closed phase can invalidate an attestation.
    if (!validProgress(result, removedCount)) return failed;
    if (participant.allowSuppressionEvidence === false && supplied.length > 0) return failed;
    const kept = new Map([...keptSuppression, ...supplied].map(evidence => [evidenceKey(evidence), evidence]));
    return { ...step, status: result.status, removedCount: result.removedCount, keptSuppression: [...kept.values()] };
  } catch {
    // Record a retryable failure without persisting the participant's error or any subject data.
    return failed;
  }
}

async function resumeWithProgress({ deps, record, participant, input }: {
  deps: ProgressDeps;
  record: ErasureRecord;
  participant: ErasureProgressParticipant;
  input: ParticipantInput;
}): Promise<ErasureStatus | null> {
  // Refuse before effects if the host cannot atomically retain the participant's evidence.
  if (!deps.repo.checkpointParticipant) throw new SubjectErasureError('progress-repo-required');
  const previous = record.checkpoints?.find(entry => entry.id === participant.id);
  const progress = await collectProgress(participant, input, previous);
  const updated = await deps.repo.checkpointParticipant({
    locator: record.locator, expectedRevision: record.revision, progress,
    receipt: progress.status === 'completed' ? makeReceipt(record, deps.clock) : null,
  });
  return updated ? toStatus(updated, deps.byId) : readStatus(deps, record.locator);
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

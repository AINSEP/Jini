import type { ErasureLocator, ErasureRecord, ErasureRepo, SubjectRef } from '../index.js';

function subjectKey({ scope, id }: SubjectRef): string {
  return JSON.stringify([scope, id]);
}

class TestIntakeAbort extends Error {}

export function createMemoryErasureRepo(): ErasureRepo & {
  isBlocked(subject: SubjectRef): boolean;
  abortNextIntake(): void;
} {
  const requests = new Map<string, ErasureRecord>();
  let blocked = new Set<string>();
  let abortIntake = false;
  return {
    isBlocked: subject => blocked.has(subjectKey(subject)),
    abortNextIntake: () => { abortIntake = true; },
    async intake({ locator, steps }) {
      const prior = requests.get(locator.requestId);
      const key = subjectKey(locator.subject);
      if (prior) return subjectKey(prior.locator.subject) === key ? structuredClone(prior) : null;
      const row = structuredClone({ locator, steps, revision: 0, receipt: null });
      // A staged block is invisible until the request and block can commit together.
      const staged = new Set(blocked).add(key);
      if (abortIntake) {
        abortIntake = false;
        throw new TestIntakeAbort('Injected failure before the intake commit');
      }
      requests.set(locator.requestId, row);
      blocked = staged;
      return structuredClone(row);
    },
    async read(locator) {
      const row = requests.get(locator.requestId);
      if (!row || subjectKey(row.locator.subject) !== subjectKey(locator.subject)) return null;
      return structuredClone(row);
    },
    async scanUnfinished({ scope, limit, afterRequestId }) {
      return [...requests.values()]
        .filter(row => row.receipt === null && row.locator.subject.scope === scope)
        .map(row => row.locator.requestId)
        .sort()
        .filter(id => afterRequestId === undefined || id > afterRequestId)
        .slice(0, limit)
        .map(id => structuredClone(requests.get(id)!.locator));
    },
    async checkpointParticipant({ locator, expectedRevision, progress, receipt }) {
      const row = requests.get(locator.requestId);
      if (!row || row.receipt || row.revision !== expectedRevision) return null;
      if (subjectKey(row.locator.subject) !== subjectKey(locator.subject)) return null;
      const checkpoints = [...(row.checkpoints ?? []).filter(entry => entry.id !== progress.id), progress];
      const revision = row.revision + Number(progress.status === 'completed');
      const next = structuredClone({ ...row, checkpoints, revision, receipt });
      requests.set(locator.requestId, next);
      return structuredClone(next);
    },
    async checkpoint({ locator, expectedRevision, receipt }) {
      // No await between checking and writing: concurrent callers must not both win.
      const row = requests.get(locator.requestId);
      if (!row || row.receipt !== null || row.revision !== expectedRevision) return null;
      if (subjectKey(row.locator.subject) !== subjectKey(locator.subject)) return null;
      const next = structuredClone({ ...row, revision: row.revision + 1, receipt });
      requests.set(locator.requestId, next);
      return structuredClone(next);
    },
  };
}

export function createTestLane(): <T>(input: { subject: SubjectRef; run: () => Promise<T> }) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return async ({ subject, run }) => {
    const key = subjectKey(subject);
    const previous = tails.get(key);
    const work = (previous ?? Promise.resolve()).then(run, run);
    tails.set(key, work);
    try {
      return await work;
    } finally {
      if (tails.get(key) === work) tails.delete(key);
    }
  };
}

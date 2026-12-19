import type { AgentEvent, ChatTurnStatus } from '@jini-ai/core/contracts/site/chat-core';
import type { DoorEvent, DoorRead, ReadInput } from './contracts.js';

export function terminal(status: string): status is 'succeeded' | 'failed' | 'canceled' {
  return status === 'succeeded' || status === 'failed' || status === 'canceled';
}

export interface RunObserver {
  readonly status: ChatTurnStatus;
  event(event: AgentEvent, eventId?: string): void;
  projection(events: readonly AgentEvent[], content?: string): void;
  state(status: ChatTurnStatus): void;
  read(options?: Omit<ReadInput, 'runId'>): Promise<DoorRead>;
  close(): void;
}

function identity(event: AgentEvent): string | undefined {
  const wire = event as AgentEvent & { eventId?: string; cursor?: string | number };
  return wire.eventId ?? (wire.cursor === undefined ? undefined : 'cursor:' + wire.cursor);
}

function repeatedInCheckpoint(event: AgentEvent, ids: Set<string>, seen: Set<string>): boolean {
  const id = identity(event);
  if (id === undefined) return false;
  if (ids.has(id)) return true;
  ids.add(id);
  seen.add(id);
  return false;
}

function newActivity(kind: string, occurrences: Map<string, number>, counts: ReadonlyMap<string, number>): boolean {
  const n = (occurrences.get(kind) ?? 0) + 1;
  occurrences.set(kind, n);
  return n > (counts.get(kind) ?? 0);
}

function validateRead(cursor: number, waitMs: number, length: number) {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > length) throw new RangeError('Invalid run cursor');
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new RangeError('Invalid wait');
}

/** Append-only history for one logical turn. Never send extension data, raw output,
 * tool arguments/results or interrupt metadata across the renderer boundary. */
export function createRunObserver(): RunObserver {
  const log: DoorEvent[] = [];
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const waiters = new Set<() => void>();
  let text = '';
  let status: ChatTurnStatus = 'running';
  let closed = false;
  function publish(event: DoorEvent) {
    log.push(Object.freeze(event));
    for (const wake of waiters) wake();
  }
  function state(next: ChatTurnStatus) {
    if (closed || terminal(status) || status === next) return;
    // A delivery segment may close or a saved row may still say running while parked.
    if (status === 'interrupted' && next === 'disconnected') return;
    status = next;
    publish({ kind: 'state', status });
  }
  function append(value: string) {
    if (!value) return;
    text += value;
    publish({ kind: 'text', text: value });
  }
  function activity(type: string) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
    publish({ kind: 'activity', type });
  }
  return {
    get status() { return status; },
    state,
    event(event, id = identity(event)) {
      if (closed || terminal(status) || (id !== undefined && seen.has(id))) return;
      if (id !== undefined) seen.add(id);
      if (status === 'disconnected') state('running');
      if (event.kind === 'text') append(event.text);
      else activity(event.kind);
    },
    projection(events, content = '') {
      if (closed || terminal(status)) return;
      // Checkpoints are cumulative and may coalesce deltas. Match occurrences, not
      // values: two equal live tokens can legitimately follow one another.
      const occurrences = new Map<string, number>();
      const ids = new Set<string>();
      let saved = '';
      for (const event of events) {
        if (repeatedInCheckpoint(event, ids, seen)) continue;
        if (event.kind === 'text') { saved += event.text; continue; }
        if (newActivity(event.kind, occurrences, counts)) activity(event.kind);
      }
      if (content.startsWith(saved)) saved = content;
      if (saved.startsWith(text)) append(saved.slice(text.length));
    },
    async read({ cursor = 0, waitMs = 0 } = {}) {
      validateRead(cursor, waitMs, log.length);
      if (!closed && cursor === log.length && waitMs && !terminal(status) && status !== 'interrupted') {
        await new Promise<void>(resolve => {
          const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
          const timer = setTimeout(wake, Math.min(waitMs, 2_147_483_647));
          waiters.add(wake);
        });
      }
      return { events: log.slice(cursor), text, cursor: log.length, status, done: terminal(status), pending: status === 'interrupted' };
    },
    close() {
      state('disconnected');
      closed = true;
      for (const wake of waiters) wake();
    },
  };
}

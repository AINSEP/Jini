import type { AheadNotice } from '@jini-ai/core/contracts/site/notification-channel';
import type { RoutineJobHandler } from './handlers.js';
import { nextRunAtForSchedule } from './schedule.js';
import type { Routine } from './types.js';

export interface RoutineOccurrence {
  id: string;
  name: string;
  at: number;
  nextAt: number | null;
  previousAt: number | null;
}

export type RoutineAheadOccurrence = Omit<AheadNotice, 'key'> & { routineId: string; channels: string[] };

function nextAt(routine: Routine, after: number): number | null {
  return nextRunAtForSchedule({ schedule: routine.schedule }, { now: new Date(after) })?.getTime() ?? null;
}

function hasProjectedSlots(routine: Routine): boolean {
  if (!routine.enabled || routine.approvalPending || routine.importIssue) return false;
  // Memory-backed stores do not persist timer slots. A finished once run still must stay off the calendar.
  return !(routine.schedule.kind === 'once' && routine.nextRunAt == null && routine.lastRun);
}

function* routineOccurrences(routine: Routine, from: number, to: number): Generator<RoutineOccurrence> {
  if (!hasProjectedSlots(routine)) return;
  // Persisted admission can defer the first slot past one the schedule formula would predict.
  const first = routine.nextRunAt;
  let previousAt = null;
  let at = first != null && first >= from ? first : nextAt(routine, from - 1);
  while (at !== null && at < to) {
    const upcoming = nextAt(routine, at);
    yield { id: routine.id, name: routine.name, at, nextAt: upcoming, previousAt };
    previousAt = at;
    at = upcoming;
  }
}

export function listRoutineOccurrences(routines: readonly Routine[], { from, to }: { from: number; to: number }): RoutineOccurrence[] {
  return routines.flatMap(routine => [...routineOccurrences(routine, from, to)])
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

function reminderTemplate(routine: Routine, content: { title: string; body: string }, channels: string[]) {
  const timezone = 'timezone' in routine.schedule ? routine.schedule.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { routineId: routine.id, channels, ...content, title: routine.name,
    severity: routine.delivery?.severity ?? 'normal', timezone } as const;
}

function upcomingForRoutine(routine: Routine, options: {
  now: number; horizonMs: number; limit: number; matches: (channels: string[]) => boolean;
  getHandler: (kind: string) => RoutineJobHandler | undefined;
}): RoutineAheadOccurrence[] {
  if (!routine.job) return [];
  const channels = routine.delivery?.channels.length ? routine.delivery.channels : ['desktop'];
  if (!options.matches(channels)) return [];
  const content = options.getHandler(routine.job.kind)?.aheadContent?.(routine.job.input);
  if (!content) return [];
  const entries: RoutineAheadOccurrence[] = [];
  const notice = reminderTemplate(routine, content, channels);
  for (const { at } of routineOccurrences(routine, options.now + 1, options.now + options.horizonMs)) {
    entries.push({ ...notice, at });
    // No single routine can contribute more rows than the final result limit.
    if (entries.length >= options.limit) break;
  }
  return entries;
}

export function upcomingRoutineOccurrences(routines: readonly Routine[], options: Parameters<typeof upcomingForRoutine>[1]): RoutineAheadOccurrence[] {
  if (options.limit <= 0) return [];
  return routines.flatMap(routine => upcomingForRoutine(routine, options))
    .sort((a, b) => a.at - b.at || a.routineId.localeCompare(b.routineId)).slice(0, options.limit);
}

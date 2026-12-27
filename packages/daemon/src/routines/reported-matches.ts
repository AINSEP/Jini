import type { RoutineJobOutcome, RoutineMatch } from './handlers.js';
import type { RoutineRunCompletion } from './types.js';

const MAX_REPORTED_MATCHES = 2_000;
const MAX_MATCHES_PER_RUN = 200;
const MAX_KEY_LENGTH = 512;

export function mergeReportedMatches(previous: readonly string[], newlyReported: readonly string[]): string[] {
  const seen = new Set(previous);
  for (const key of newlyReported) {
    // A resumed delivery can repeat its receipt. Keep the most recent checkpoint for that key.
    seen.delete(key);
    seen.add(key);
  }
  return [...seen].slice(-MAX_REPORTED_MATCHES);
}

export function readRunMatches(outcome: RoutineJobOutcome | RoutineRunCompletion): readonly RoutineMatch[] {
  // The failure notice follows the normal delivery path, even if the handler returned matches.
  if (outcome.status !== 'succeeded' || !('matches' in outcome)) return [];
  const matches = outcome.matches ?? [];
  // Bound the checkpoint and refuse unstable or empty keys rather than silently losing results.
  if (!Array.isArray(matches) || matches.length > MAX_MATCHES_PER_RUN || !matches.every(validMatch)) {
    throw new Error('A job may report up to 200 matches, each with a title and a stable key of 1–512 characters.');
  }
  return matches;
}

function validMatch(value: RoutineMatch | null): boolean {
  return validKey(value?.key) && typeof value?.title === 'string' && validUrl(value.url);
}

function validKey(key: unknown): boolean {
  return typeof key === 'string' && key.length <= MAX_KEY_LENGTH && key.trim().length > 0;
}

function validUrl(url: unknown): boolean {
  return url === undefined || typeof url === 'string';
}

export function selectNewMatches(matches: readonly RoutineMatch[], reported: readonly string[]): RoutineMatch[] {
  const seen = new Set(reported);
  return matches.filter(({ key }) => {
    // Duplicate rows within a single run should also appear only once in its notice.
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

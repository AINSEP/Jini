import { ProjectError } from '../core/project.js';

const MAX_PINS = 512;
const PIN_ID = /^[A-Za-z0-9_-]{1,100}$/;
const REVISION_ID = /^[a-f0-9]{64}$/;
/** Upper bound for the pretty-printed ledger, independently of the project tree limit. */
export const PIN_METADATA_BYTES = MAX_PINS * 180 + 32;

export function checkRevisionPins(value: unknown): void {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidPins();
  const entries = Object.entries(value);
  if (entries.length > MAX_PINS) invalidPins();
  for (const [key, revision] of entries) {
    if (!PIN_ID.test(key) || typeof revision !== 'string' || !REVISION_ID.test(revision)) invalidPins();
  }
}

function invalidPins(): never {
  throw new ProjectError({ code: 'CORRUPT', message: 'invalid revision pins' });
}

export function changeRevisionPin(
  previous: Readonly<Record<string, string>> | undefined,
  { pinId, revisionId, release }: { pinId: string; revisionId: string; release: boolean },
): Readonly<Record<string, string>> | undefined {
  if (!PIN_ID.test(pinId)) throw new ProjectError({ code: 'INVALID_CHANGE', message: 'invalid revision pin identifier' });
  const pins = new Map(Object.entries(previous ?? {}));
  const pinned = pins.get(pinId);
  if (release && pinned !== revisionId) return previous;
  if (release) {
    pins.delete(pinId);
    return Object.fromEntries(pins);
  }
  if (pinned === revisionId) return previous;
  if (pinned !== undefined) throw new ProjectError({ code: 'CONFLICT', message: 'revision pin is already in use' });
  if (pins.size >= MAX_PINS) throw new ProjectError({ code: 'LIMIT', message: 'revision pin limit reached' });
  pins.set(pinId, revisionId);
  return Object.fromEntries(pins);
}

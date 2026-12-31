import { ALLOW_FILE, includesPath, readAllowEntries, type AllowEntry } from './allowlist.js';
import type { Finding } from './findings.js';

export const GAP_FILE = 'jini-gaps.json';
export const OWNER_LABEL = 'jini-gap-approved';
export const GAP_TRAILER = 'JINI GAP';

/** The gap trailer alone, or followed by a colon and the author's note on what is missing. */
export function isGapTrailer({ value }: { value: string }): boolean {
  return value === GAP_TRAILER || value.startsWith(`${GAP_TRAILER}: `);
}

export interface LabelEvent {
  event: string;
  actor?: { id: number } | null;
  label?: { name: string };
}

interface Gap extends AllowEntry {
  entryPoint: string;
}

export function ownerApproved(events: LabelEvent[], owners: number[]): boolean {
  // An unlabel or a later reapplication supersedes the prior owner's decision.
  const last = events.findLast(event => event.label?.name === OWNER_LABEL && ['labeled', 'unlabeled'].includes(event.event));
  return last?.event === 'labeled' && owners.includes(last.actor?.id ?? 0);
}

function readGaps(text = '[]'): Gap[] {
  const entries = readAllowEntries(text) as Gap[];
  if (!entries.every(entry => typeof entry.entryPoint === 'string' && entry.entryPoint.startsWith('@jini-ai/'))) {
    throw new Error(`${GAP_FILE}: every gap needs a Jini entryPoint`);
  }
  return entries;
}

function covers(item: Finding, allowed: AllowEntry[], gaps: Gap[]): boolean {
  if (item.rule === 'baseline') return false;
  return allowed.some(entry => includesPath(entry, item.path) && gaps.some(gap =>
    gap.jiniGap === entry.jiniGap && gap.entryPoint === item.entryPoint && includesPath(gap, item.path)));
}

function key({ path, reason, jiniGap, expires }: AllowEntry): string {
  return JSON.stringify([path, reason, jiniGap, expires]);
}

export function newAllowEntries(before: string | undefined, after: string | undefined): boolean {
  const previous = new Set(readAllowEntries(before).map(key));
  return readAllowEntries(after).some(entry => !previous.has(key(entry)));
}

export function newGapEntries(ancestor: string | undefined, trusted: string | undefined, proposed: string | undefined): boolean {
  if (proposed === ancestor) return false;
  const gapKey = (entry: Gap) => JSON.stringify([key(entry), entry.entryPoint]);
  const previous = new Set([...readGaps(ancestor), ...readGaps(trusted)].map(gapKey));
  return readGaps(proposed).some(entry => !previous.has(gapKey(entry)));
}

export function requiresOwner(path: string): Finding {
  return { path, rule: 'allowlist', message: `${path}: new exceptions need the owner-applied ${OWNER_LABEL} PR label` };
}

export function reviewFindings(allow: string | undefined, registered: string | undefined, approved: boolean, findings: Finding[]): { outstanding: Finding[]; hasWaivedGap: boolean } {
  const today = new Date().toISOString().slice(0, 10);
  const allowed = readAllowEntries(allow);
  const gaps = readGaps(registered).filter(gap => gap.expires >= today);
  const expired: Finding[] = allowed.filter(entry => entry.expires < today).map(entry => ({
    path: ALLOW_FILE, rule: 'allowlist', message: `${ALLOW_FILE}: ${entry.path} expired on ${entry.expires}`,
  }));
  const active = allowed.filter(entry => entry.expires >= today);
  const outstanding = findings.filter(item => !approved || !covers(item, active, gaps));
  return { outstanding: [...expired, ...outstanding], hasWaivedGap: outstanding.length < findings.length };
}

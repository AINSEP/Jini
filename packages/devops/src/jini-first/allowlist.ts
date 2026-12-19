import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import type { Finding } from './findings.js';

export const ALLOW_FILE = 'jini-first.allow.json';
const FILE = ALLOW_FILE;
export interface AllowEntry {
  path: string;
  reason: string;
  jiniGap: string;
  expires: string;
}

function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path !== '.' && path !== '..' && !path.startsWith('../')
    && !path.includes('\\') && !posix.isAbsolute(path) && posix.normalize(path) === path;
}

function validDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  // Date.parse rolls some out-of-range days into the next month.
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

function validGap(value: unknown): boolean {
  return typeof value === 'string' && /^(?:https?:\/\/[^/\s]+\/\S+|(?:\.?\/)?[\w./-]*inbox\.md(?:#\S+)?)$/i.test(value);
}

function validEntry(value: unknown): value is AllowEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<AllowEntry>;
  return validPath(entry.path) && typeof entry.reason === 'string' && Boolean(entry.reason.trim())
    && validGap(entry.jiniGap) && validDate(entry.expires);
}

function invalid(message: string): Finding {
  return { path: FILE, rule: 'allowlist', message: `${FILE}: ${message}` };
}

export function readAllowEntries(text = '[]'): AllowEntry[] {
  const entries: unknown = JSON.parse(text);
  if (!Array.isArray(entries) || !entries.every(validEntry)) {
    throw new Error(`${FILE}: expected entries with a relative path, reason, jiniGap link and YYYY-MM-DD expiry`);
  }
  return entries;
}

export function includesPath(entry: AllowEntry, path: string): boolean {
  const scope = entry.path.replace(/\/$/, '');
  return path === scope || path.startsWith(`${scope}/`);
}

function evaluate(entries: unknown, findings: Finding[], today: string): Finding[] {
  if (!Array.isArray(entries)) return [...findings, invalid('expected an array of entries')];
  const allowed = new Set<string>();
  const errors: Finding[] = [];
  entries.forEach((entry, index) => {
    if (!validEntry(entry)) errors.push(invalid(`entry ${index + 1} needs a relative path, reason, jiniGap link and YYYY-MM-DD expiry`));
    // An expiry date is valid through that UTC calendar day.
    else if (entry.expires < today) errors.push(invalid(`${entry.path} expired on ${entry.expires}`));
    else allowed.add(entry.path.replace(/\/$/, ''));
  });
  return [...errors, ...findings.filter(({ path }) => ![...allowed].some(item => path === item || path.startsWith(`${item}/`)))];
}

export function applyAllowlist(file: string, findings: Finding[], today = new Date().toISOString().slice(0, 10)): Finding[] {
  if (!existsSync(file)) return findings;
  try {
    return evaluate(JSON.parse(readFileSync(file, 'utf8')) as unknown, findings, today);
  } catch {
    return [...findings, invalid('could not read a valid JSON allowlist')];
  }
}

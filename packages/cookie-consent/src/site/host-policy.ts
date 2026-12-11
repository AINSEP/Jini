import { ToolInputError } from '@jini-ai/core/tool-input-errors';
import { OPTIONAL, type ConsentConfig, type Optional } from '../contract.js';
import { consentSourceHost, matchKnownTracker, normalizeConsentHost } from './trackers.js';

export interface TrackerHostDecision {
  readonly decision: 'keep' | 'ask' | 'remove';
  readonly category: Optional;
}

export interface TrackerHostPolicy {
  readonly version: 1;
  readonly hosts: Readonly<Record<string, TrackerHostDecision>>;
}

/** Stored with the site revision, independently of the visitor preference version. */
export interface SiteConsentPolicy extends ConsentConfig {
  trackerPolicy?: TrackerHostPolicy;
}

export interface TrackerFinding extends TrackerHostDecision {
  readonly host: string;
  readonly vendor: string | null;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseDecision({ host, value }: { host: string; value: unknown }): TrackerHostDecision {
  const row = object(value);
  if (!row || (row.decision !== 'keep' && row.decision !== 'ask' && row.decision !== 'remove')) {
    throw new ToolInputError({ message: `Tracker decision for "${host}" must be keep, ask, or remove.` });
  }
  if (!OPTIONAL.includes(row.category as Optional)) {
    throw new ToolInputError({ message: `Tracker category for "${host}" must be functional, analytics, or marketing.` });
  }
  return { decision: row.decision, category: row.category as Optional };
}

function parseHosts(hosts: Record<string, unknown>): TrackerHostPolicy['hosts'] {
  const entries = Object.entries(hosts);
  if (entries.length > 200) throw new ToolInputError({ message: 'Tracker policy supports at most 200 hosts.' });
  const normalized = new Map<string, TrackerHostDecision>();
  for (const [key, value] of entries) {
    const host = normalizeConsentHost({ host: key });
    if (!host) throw new ToolInputError({ message: `Invalid tracker host "${key}". Supply a DNS name without a URL path or port.` });
    if (normalized.has(host)) throw new ToolInputError({ message: `Tracker host "${host}" is listed more than once.` });
    normalized.set(host, parseDecision({ host, value }));
  }
  return Object.fromEntries(normalized);
}

/** A v1 policy is optional in legacy revisions. Reject future versions on authoring writes. */
export function parseTrackerHostPolicy({ value }: { value: unknown }, _optional = {}): TrackerHostPolicy {
  const policy = object(value);
  if (policy?.version !== 1) throw new ToolInputError({ message: 'Unsupported tracker policy version. Expected version 1.' });
  const hosts = object(policy.hosts);
  if (!hosts) throw new ToolInputError({ message: 'Tracker policy hosts must be a JSON object.' });
  return { version: 1, hosts: parseHosts(hosts) };
}

/** Return the existing object on a repeated choice so the host can avoid a redundant revision. */
export function withTrackerHostDecision({ policy, host, choice }: {
  policy?: TrackerHostPolicy;
  host: string;
  choice: TrackerHostDecision;
}, _optional = {}): TrackerHostPolicy {
  const update = parseTrackerHostPolicy({ value: { version: policy ? policy.version : 1, hosts: { [host]: choice } } });
  const [key, entry] = Object.entries(update.hosts)[0]!;
  const prior = policy?.hosts[key];
  if (policy && prior?.decision === entry.decision && prior.category === entry.category) return policy;
  return parseTrackerHostPolicy({ value: { version: 1, hosts: { ...policy?.hosts, [key]: entry } } });
}

function ownerChoice(policy: TrackerHostPolicy | undefined, host: string, parent?: string) {
  if (policy?.version !== 1) return undefined;
  return policy.hosts[host] ?? (parent ? policy.hosts[parent] : undefined);
}

/** Exact owner decisions win over a curated parent host; a known tracker defaults to Ask. */
export function resolveTrackerHost({ host, trackerPolicy }: {
  host: string;
  trackerPolicy?: TrackerHostPolicy | undefined;
}, _optional = {}): TrackerFinding | undefined {
  const normalized = normalizeConsentHost({ host });
  if (!normalized) return undefined;
  const known = matchKnownTracker({ host: normalized });
  const choice = ownerChoice(trackerPolicy, normalized, known?.host);
  if (choice) return { host: normalized, vendor: known?.vendor ?? null, ...choice };
  if (known) return { host: normalized, vendor: known.vendor, category: known.category, decision: 'ask' };
  return undefined;
}

/** Declarations and raw external tags use the identical host policy. */
export function resolveTrackerSource({ src, trackerPolicy }: {
  src: string;
  trackerPolicy?: TrackerHostPolicy | undefined;
}, _optional = {}): TrackerFinding | undefined {
  const host = consentSourceHost({ src });
  return host ? resolveTrackerHost({ host, trackerPolicy }) : undefined;
}

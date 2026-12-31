/**
 * @file Replacing a domain's nameservers through a saved registrar connection. The change is a
 * one-RRset `DnsChangePlan`, so it is fingerprinted and shown like any other DNS change, and it is
 * verified with the parent-zone delegation check. A registrar with no adapter gets manual steps.
 */
import type { ProviderResult } from '@jini-ai/core/provider-registry';
import { DEFAULT_DNS_TTL, type AuthoritativeDnsPort, type DnsChangePlan, type DnsInstructions, type DnsProviderContext, type DnsRecord } from './contract.js';
import { checkDelegation, settlePort, type DelegationCheck } from './delegation.js';
import { relativeHost } from './manual.js';
import { fingerprintPlan } from './plan.js';
import { normalizeDnsName } from './records.js';

/** A registrar's documented nameserver API. A registrar without one has no adapter. */
export interface DnsRegistrar {
  readonly id: string;
  readonly label: string;
  getNameservers(ctx: DnsProviderContext, required: { readonly domain: string }): Promise<ProviderResult<readonly string[]>>;
  /** Replaces the whole set. */
  setNameservers(ctx: DnsProviderContext, required: { readonly domain: string; readonly nameservers: readonly string[] }): Promise<ProviderResult<unknown>>;
}

/** The saved connection for one domain's registrar. */
export interface DnsRegistrarConnection {
  readonly registrar: DnsRegistrar;
  readonly context: DnsProviderContext;
}

export interface NameserverChangePlan {
  readonly domain: string;
  /** False: no registrar connection can write this; `instructions` holds the manual steps. */
  readonly supported: boolean;
  readonly before: readonly string[];
  readonly after: readonly string[];
  readonly plan: DnsChangePlan;
  readonly instructions: DnsInstructions;
}

export type NameserverApplyOutcome =
  | { readonly status: 'applied' | 'unknown'; readonly delegation: DelegationCheck; readonly message: string }
  | { readonly status: 'stale' | 'rejected' | 'unreadable'; readonly message: string };

const nameserverSet = (names: readonly string[]): string[] => [...new Set(names.map(name => normalizeDnsName({ name })))].sort();

const sameSet = (left: readonly string[], right: readonly string[]): boolean => left.join() === right.join();

const nsRecord = (domain: string, values: readonly string[]): DnsRecord => ({ name: domain, type: 'NS', ttl: DEFAULT_DNS_TTL, values });

function manualSteps(domain: string, before: readonly string[], after: readonly string[]): DnsInstructions {
  const rows = (values: readonly string[], action: 'add' | 'remove') => values.map(value => (
    { action, type: 'NS' as const, name: domain, host: relativeHost({ name: domain, zone: domain }), value, ttl: DEFAULT_DNS_TTL }));
  return {
    zone: domain,
    rows: [...rows(before.filter(ns => !after.includes(ns)), 'remove'), ...rows(after.filter(ns => !before.includes(ns)), 'add')],
    notes: [`Change the nameservers of ${domain} at the registrar to exactly: ${after.join(', ')}.`, 'Then check the delegation with dns_plan.'],
  };
}

/** The registrar's own list when it has an adapter, otherwise what the parent zone publishes. */
async function currentNameservers(domain: string, resolver: AuthoritativeDnsPort, connection: DnsRegistrarConnection | undefined): Promise<readonly string[] | undefined> {
  if (!connection) {
    const delegation = await checkDelegation({ zone: domain, resolver });
    return delegation.state === 'unknown' ? undefined : delegation.nameservers;
  }
  const result = await settlePort({ call: () => connection.registrar.getNameservers(connection.context, { domain }) });
  return result.status === 'ok' ? nameserverSet(result.value) : undefined;
}

/** Read the current nameservers and describe the exact before and after. Writes nothing. */
export async function planNameserverChange(
  required: { readonly domain: string; readonly nameservers: readonly string[]; readonly resolver: AuthoritativeDnsPort },
  optional: { readonly connection?: DnsRegistrarConnection | undefined } = {},
): Promise<NameserverChangePlan> {
  const domain = normalizeDnsName({ name: required.domain });
  const after = nameserverSet(required.nameservers);
  const read = await currentNameservers(domain, required.resolver, optional.connection);
  const before = read ?? [];
  const body: Omit<DnsChangePlan, 'fingerprint'> = {
    providerId: optional.connection?.registrar.id ?? 'manual', zone: domain, preserved: [], blockers: [],
    inventory: read === undefined ? 'unknown' : 'complete',
    changes: read === undefined || sameSet(before, after) ? [] : [{ op: 'update', before: nsRecord(domain, before), after: nsRecord(domain, after), reason: 'Replace the nameservers at the registrar.' }],
  };
  return {
    domain, before, after, supported: optional.connection !== undefined,
    plan: { ...body, fingerprint: fingerprintPlan({ plan: body }) },
    instructions: manualSteps(domain, before, after),
  };
}

/** Apply a reviewed plan if the registrar still holds its `before` set, then check the delegation. */
export async function applyNameserverChange(
  required: { readonly change: NameserverChangePlan; readonly connection: DnsRegistrarConnection; readonly resolver: AuthoritativeDnsPort },
  _optional: Record<string, never> = {},
): Promise<NameserverApplyOutcome> {
  const { change, connection, resolver } = required;
  const { domain, before, after } = change;
  const current = await currentNameservers(domain, resolver, connection);
  if (current === undefined) return { status: 'unreadable', message: 'The registrar did not return the current nameservers, so nothing was changed.' };
  if (!sameSet(current, before)) return { status: 'stale', message: `The nameservers are now ${current.join(', ')}; review the change again.` };
  const written = await settlePort({ call: () => connection.registrar.setNameservers(connection.context, { domain, nameservers: after }) });
  if (written.status === 'rejected') return { status: 'rejected', message: written.error.message };
  const delegation = await checkDelegation({ zone: domain, resolver }, { expectedNameservers: after });
  if (written.status === 'unknown') return { status: 'unknown', delegation, message: 'The registrar did not confirm the change. Check its current nameservers before retrying.' };
  return { status: 'applied', delegation, message: delegation.state === 'delegated' ? delegation.reason : `The registrar accepted the change; it is not visible yet. ${delegation.reason}` };
}

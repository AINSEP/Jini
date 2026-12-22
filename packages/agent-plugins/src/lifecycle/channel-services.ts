/** The pure half of the channel-services Agent Plugin contribution: the descriptor parser and the
 * shape a created channel service must have. A host passes both to `definePluginServiceContribution`
 * with `kind: 'channel'`; nothing here reads the disk or loads a module. */
import { isNonArrayRecord } from '@jini-ai/core/records';
import type { PluginContributionParseResult } from './contribution-types.js';
import type { ProviderContributionDescriptor } from './provider-contribution.js';

/** A channel service: binds one adapter to the host's ports. The ports stay channel-specific. */
export interface PluginChannelService {
  bind(ports: unknown, options?: unknown): unknown;
}

const SERVICE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** Parses a plugin's channel-services file. Unknown keys are ignored.
 * @complexity O(p) in the declared provider count. */
export function parseChannelServicesFile(required: { readonly raw: string }, _optional: Record<string, never> = {}): PluginContributionParseResult<ProviderContributionDescriptor> {
  let value: unknown;
  try { value = JSON.parse(required.raw); }
  catch { return { ok: false, reason: 'not valid JSON' }; }
  const file = { value };
  if (!isNonArrayRecord(file) || file.value.schemaVersion !== 1) return { ok: false, reason: 'schemaVersion must be 1' };
  if (!Array.isArray(file.value.providers)) return { ok: false, reason: 'providers must be an array' };
  const descriptors: ProviderContributionDescriptor[] = [];
  for (const [index, entry] of file.value.providers.entries()) {
    const result = parseDescriptor(entry, `providers[${index}]`);
    if (typeof result === 'string') return { ok: false, reason: result };
    if (descriptors.some(seen => seen.id === result.id)) return { ok: false, reason: `providers[${index}].id is declared twice` };
    descriptors.push(result);
  }
  return { ok: true, descriptors };
}

function parseDescriptor(entry: unknown, at: string): ProviderContributionDescriptor | string {
  const record = { value: entry };
  if (!isNonArrayRecord(record)) return `${at} must be an object`;
  const { id, module, label } = record.value;
  if (typeof id !== 'string' || !SERVICE_ID.test(id)) return `${at}.id must be a lowercase service id`;
  if (typeof module !== 'string' || !module.endsWith('.mjs') || module.startsWith('/')) return `${at}.module must be a relative path ending in .mjs`;
  if (label !== undefined && typeof label !== 'string') return `${at}.label must be a string`;
  return { id, module, ...(label === undefined ? {} : { label }) };
}

/** Validates the value a channel module's `create({ scope })` factory returned. @complexity O(1). */
export function asPluginChannelService(required: { readonly exported: unknown }, _optional: Record<string, never> = {}): PluginChannelService | string {
  const record = { value: required.exported };
  return isNonArrayRecord(record) && typeof record.value.bind === 'function'
    ? record.value as unknown as PluginChannelService : 'its channel service needs bind()';
}

import { refusal, segment, ZONES_PAGING } from './api.mjs';

/** Hostname validation is deliberately strict: no URL, wildcard, port or inferred parent zone.
 * Keep every label intact. Only zone discovery may select a parent from the account inventory. */
export function normalizeDomain({ domain, kit }, _options = {}) {
  const name = String(domain).trim().toLowerCase().replace(/\.$/, '');
  if (name.length > 253 || !name.includes('.') || !name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw refusal({ kit, code: 'CLOUDFLARE_INVALID_DOMAIN', message: 'Enter the site hostname, such as example.com or app.example.com, without https://, a port or a path, then preview again.' });
  }
  return name;
}

/** Absorbs the old Pages zone discovery; verifies active full zone AND exact account ownership.
 * Finds the zone for the hostname or its closest parent in this exact account.
 * Returns null when the account has no matching zone, so a Pages hostname can use external DNS. */
export async function resolveZone({ api, domain, zoneId }, _options = {}) {
  const zones = zoneId ? [{ id: zoneId }] : await api.list({ path: `/zones?account.id=${segment({ value: api.accountId })}` }, ZONES_PAGING);
  const selected = zoneId ? zones[0] : closestZone({ zones, domain });
  if (!selected?.id) return null;
  const zone = await api.request({ path: `/zones/${segment({ value: selected.id })}` });
  assertSelectedZone({ api, zone, selected, domain });
  return { id: selected.id, name: zone.name };
}

/** Exact hostname zone first, otherwise the longest parent zone (a subdomain's zone). */
function closestZone({ zones, domain }, _options = {}) {
  return zones.filter(zone => typeof zone.name === 'string' && (zone.name === domain || domain.endsWith(`.${zone.name}`)))
    .sort((left, right) => right.name.length - left.name.length)[0];
}

function assertSelectedZone({ api, zone, selected, domain }, _options = {}) {
  const inZone = typeof zone?.name === 'string' && (zone.name === domain || domain.endsWith(`.${zone.name}`));
  if (!inZone || zone.account?.id !== api.accountId) throw refusal({ kit: api.kit, code: 'CLOUDFLARE_ZONE_MISMATCH', message: `${domain} does not match zone ${selected.id} in account ${api.accountId}. Select the correct domain, account and Zone ID.` });
  if (zone.status !== 'active' || zone.type !== 'full') throw refusal({ kit: api.kit, code: 'CLOUDFLARE_ZONE_INACTIVE', message: `${domain} needs an active full Cloudflare DNS zone. Finish nameserver setup in Cloudflare, then preview again.` });
}

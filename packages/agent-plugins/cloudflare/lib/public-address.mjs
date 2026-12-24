import { PAGES_PROJECTS_PAGING, segment } from './api.mjs';
import { isOwnBinding, pagesDomainState, workerHostnameState } from './domain-status.mjs';
import { normalizeDomain } from './zones.mjs';

/** Wait before the one retry of a lookup that Cloudflare gave no answer to. */
export const ADDRESS_RETRY_WAIT_MS = 1000;
/** Most custom hostnames one lookup checks, so a Worker's certificate reads (one per zone) stay bounded. */
export const ADDRESS_CHECK_LIMIT = 5;
/** The platform's own names are the fallback address, never a custom domain. */
const PLATFORM_HOST = /\.(?:pages|workers)\.dev$/;

/**
 * The address the site should name for itself (canonical link, `og:url`, sitemap): a custom domain that
 * is attached to THIS Pages project or Worker and that Cloudflare reports live, else the platform address
 * from `fallbackUrl`. Read-only. It uses the same live rules as the publish-time domain poll (a Pages
 * domain is `active`; a Worker domain is an enabled production binding with an active certificate), minus
 * the content proof, which needs a deployment that does not exist yet.
 *
 * `customDomain` (this publish's request) is preferred when it is live; otherwise the shortest live
 * name, then alphabetical, never the API's order. A domain that is not live yet (including the one this
 * publish attaches) is passed over, so a name that does not work is never published; the next publish
 * picks it up once it is. A lookup that cannot be answered never fails a publish that works without it.
 * @returns {Promise<{ url: string, notes: string[] }>} `notes` explain, in plain words, any passed-over domain.
 * @complexity One GET for a Pages project's domains, or one for the account's Worker domains plus one
 *   certificate read per zone of the (at most {@link ADDRESS_CHECK_LIMIT}) names checked; all repeated
 *   once after {@link ADDRESS_RETRY_WAIT_MS} when Cloudflare gives no answer. O(domains).
 */
export async function resolvePublicAddress({ api, kit, targetId, resourceName, customDomain, fallbackUrl }, _options = {}) {
  const requested = requestedHostname({ customDomain, kit });
  const found = await lookUpLiveHostname({ api, kit, targetId, resourceName, requested });
  if (found.hostname) return { url: `https://${found.hostname}`, notes: [] };
  // Only now is the platform address needed, so a missing workers.dev subdomain cannot block a live custom domain.
  const url = await fallbackUrl();
  return { url, notes: fallbackNotes({ fallback: new URL(url).hostname, found, requested }) };
}

/** The requested name as elsewhere (`normalizeDomain`). An invalid one is ignored here: `publish()` refuses it itself. */
function requestedHostname({ customDomain, kit }, _options = {}) {
  if (!customDomain) return undefined;
  try { return normalizeDomain({ domain: customDomain, kit }); }
  catch { return undefined; }
}

/** Three answers: a live name, "none is live" (`notLive` lists the names checked), or no answer (`unknown`).
 * A refusal (403, 404, any other 4xx) is an answer of "cannot confirm": it is not retried. */
async function lookUpLiveHostname({ api, kit, targetId, resourceName, requested }, _options = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { return await readLiveHostname({ api, targetId, resourceName, requested }); }
    catch (error) {
      if (!gotNoAnswer({ error })) return { notLive: [] };
      if (attempt === 0) await kit.sleep(ADDRESS_RETRY_WAIT_MS);
    }
  }
  return { notLive: [], unknown: true };
}

/** A throttle, an outage, a timeout, a dropped connection or an unreadable body says nothing about the
 * hostnames, so ask once more. `api.mjs` and the host's `fetch` do not retry, so retries cannot stack. */
function gotNoAnswer({ error }, _options = {}) {
  const status = Number(error?.status);
  return !Number.isFinite(status) || status === 408 || status === 429 || status >= 500 || error.code === 'CLOUDFLARE_INVENTORY_UNKNOWN';
}

async function readLiveHostname({ api, targetId, resourceName, requested }, _options = {}) {
  const attached = targetId === 'cloudflare-workers' ? await workerCandidates({ api, resourceName }) : await pagesCandidates({ api, resourceName });
  const notLive = [];
  for (const { hostname, isLive } of preferred({ candidates: attached, requested, kit: api.kit }).slice(0, ADDRESS_CHECK_LIMIT)) {
    if (await isLive()) return { hostname, notLive: [] };
    notLive.push(hostname);
  }
  return { notLive };
}

/** The custom domains of this Pages project; each list row carries the status the publish poll reads. */
async function pagesCandidates({ api, resourceName }, _options = {}) {
  const domains = await api.list({ path: `${api.accountPath}/pages/projects/${segment({ value: resourceName })}/domains` }, PAGES_PROJECTS_PAGING);
  return domains.map(domain => ({ hostname: domain.name, isLive: async () => pagesDomainState({ domain }).active }));
}

/** The enabled production bindings of this Worker. Each binding names its own zone (`zone_id`), which is
 * where its certificate is read, so no zone has to be configured or guessed. */
async function workerCandidates({ api, resourceName }, _options = {}) {
  const listed = await api.list({ path: `${api.accountPath}/workers/domains` });
  const bindings = listed.filter(binding => isOwnBinding({ binding, resourceName }));
  const packs = new Map();
  return bindings.map(binding => ({ hostname: binding.hostname, isLive: async () => {
    const certificates = await zoneCertificates({ api, packs, zoneId: binding.zone_id });
    return workerHostnameState({ workers: { bindings, certificates }, plan: { resourceName }, hostname: binding.hostname }).active;
  } }));
}

/** One certificate read per zone. A binding with no zone proves no certificate, so it is not live. */
async function zoneCertificates({ api, packs, zoneId }, _options = {}) {
  if (typeof zoneId !== 'string' || !zoneId) return [];
  if (!packs.has(zoneId)) packs.set(zoneId, api.request({ path: `/zones/${segment({ value: zoneId })}/ssl/certificate_packs` }));
  const certificates = await packs.get(zoneId);
  return Array.isArray(certificates) ? certificates : [];
}

/** Custom hostnames only (no wildcard, malformed or platform name), once each: the requested name first,
 * then the shortest, then alphabetical. Never the API's order, which can differ between two reads. */
function preferred({ candidates, requested, kit }, _options = {}) {
  const seen = new Set();
  const rank = ({ hostname }) => (hostname === requested ? 0 : 1);
  return candidates
    .map(candidate => ({ ...candidate, hostname: customHostname({ hostname: candidate.hostname, kit }) }))
    .filter(candidate => candidate.hostname && !seen.has(candidate.hostname) && seen.add(candidate.hostname))
    .sort((left, right) => rank(left) - rank(right) || left.hostname.length - right.hostname.length || (left.hostname < right.hostname ? -1 : 1));
}

function customHostname({ hostname, kit }, _options = {}) {
  if (typeof hostname !== 'string') return undefined;
  try {
    const name = normalizeDomain({ domain: hostname, kit });
    return PLATFORM_HOST.test(name) ? undefined : name;
  } catch { return undefined; }
}

/** Why a site with a custom domain is naming its platform address, so a person is not left to find out
 * from search results. Nothing to explain (no custom domain in play, or the lookup was refused on a
 * site that asked for none) gives no note.
 * @complexity O(names); pure. */
function fallbackNotes({ fallback, found, requested }, _options = {}) {
  if (found.unknown) return [`Couldn't confirm ${requested ?? "this site's custom domains"} with Cloudflare, so this publish uses ${fallback} in search links. Publish again to retry.`];
  const names = [...new Set([...found.notLive, ...(requested ? [requested] : [])])];
  if (names.length === 0) return [];
  return [`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not confirmed as live at Cloudflare yet, so this publish uses ${fallback} in search links instead. Publish again once the domain is active.`];
}

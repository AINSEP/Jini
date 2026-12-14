import { createHash } from 'node:crypto';
import { resolveSoa } from 'node:dns/promises';
import { refusal, segment } from './api.mjs';
import { normalizeDomain, resolveZone } from './zones.mjs';
import { planDns } from './dns.mjs';
import { readDomainInventory, planBindings } from './domain-inventory.mjs';
import { pollDomains, domainErrorMessage } from './domain-status.mjs';

/** Read-only inspection. Unknown inventory always produces an empty executable change list.
 * Both hostnames retain current records, bindings, routes and individual states for the later UI.
 * Only confirmed Pages subdomains can use external DNS. */
export async function previewDomains({ api, kit, targetId, resourceName, domain, zoneId }, _options = {}) {
  const hostname = normalizeDomain({ domain, kit });
  let hostnames = [hostname, `www.${hostname}`];
  try {
    const zone = await resolveZone({ api, domain: hostname, zoneId: zoneId ?? api.zoneId });
    if (!zone) {
      if (targetId !== 'cloudflare-pages') throw refusal({ kit, code: 'CLOUDFLARE_ZONE_REQUIRED', message: `No accessible zone matches ${hostname}. Add it to this Cloudflare account or select its Zone ID and grant Zone Read.` });
      hostnames = [hostname];
      if (!await isConfirmedSubdomain({ hostname, lookup: kit.resolveSoa })) {
        return { inventoryStatus: 'unknown', targetId, resourceName, hostnames: [{ hostname, status: 'unknown' }], changes: [],
          errorCode: 'CLOUDFLARE_ZONE_REQUIRED', message: `DNS did not confirm that ${hostname} is a subdomain. Pages requires a zone for an apex domain. Add the domain to this Cloudflare account as a zone, then preview again.` };
      }
      return await previewExternalDomain({ api, targetId, resourceName, hostname });
    }
    // An apex owns its whole zone, so it keeps the apex+www pair. A subdomain is one hostname in a parent zone.
    hostnames = hostname === zone.name ? [hostname, `www.${hostname}`] : [hostname];
    const inventory = await readDomainInventory({ api, zone });
    const hosts = hostnames.map(name => planHostname({ inventory, hostname: name, targetId, resourceName, zone, accountPath: api.accountPath }));
    // A wildcard route can occur in both host views. Remove it ONCE, with the full before-image.
    const changes = [...new Map(hosts.flatMap(host => host.changes).map(change => [`${change.method}:${change.path}:${JSON.stringify(change.body)}`, change])).values()];
    const details = { targetId, resourceName, accountId: api.accountId, zone, hostnames: hosts, changes };
    return { ...details, dnsMode: 'zone', domain: hostname, inventoryStatus: 'complete', fingerprint: fingerprint({ details }), message: 'Review every change. DNS, binding and certificate propagation can interrupt the existing site. Mail, TXT and CAA records are preserved.' };
  } catch (error) {
    return { inventoryStatus: 'unknown', targetId, resourceName, hostnames: hostnames.map(name => ({ hostname: name, status: 'unknown' })), changes: [], errorCode: 'CLOUDFLARE_INVENTORY_UNKNOWN', message: `Cannot safely inspect ${hostname}. ${error.message} Complete account/zone read permissions and preview again.` };
  }
}

/** The first SOA marks the zone apex. A single-label parent cannot establish a subdomain. */
// Known gap, accepted: an unregistered name under a multi-label suffix (app.co.uk) passes, but its attach can never validate.
async function isConfirmedSubdomain({ hostname, lookup = resolveSoa }, _options = {}) {
  let name = hostname;
  while (name.includes('.')) {
    try {
      const soa = await lookup(name);
      return name !== hostname && Boolean(soa);
    } catch (error) {
      if (error?.code !== 'ENODATA' && error?.code !== 'ENOTFOUND') return false;
      name = name.slice(name.indexOf('.') + 1);
    }
  }
  return false;
}

/** A Pages custom domain whose DNS is outside this account: attach it, then hand the person the exact
 * registrar records. No DNS record in Cloudflare is read or changed. */
async function previewExternalDomain({ api, targetId, resourceName, hostname }, _options = {}) {
  const projectPath = `${api.accountPath}/pages/projects/${segment({ value: resourceName })}`;
  const attached = await api.request({ path: `${projectPath}/domains/${segment({ value: hostname })}` }, { allowMissing: true });
  const registrarRecords = registrarRecordsFor({ resourceName, hostname, domain: attached });
  const changes = attached ? [] : [{ method: 'POST', path: `${projectPath}/domains`, hostname, body: { name: hostname }, reason: `Attach ${hostname} to Pages project ${resourceName}; its DNS stays at your provider.` }];
  const status = attached?.status ?? 'not-attached';
  const hostnames = [{ hostname, status: attached ? status : 'changes-required', certificateStatus: status === 'active' ? 'active' : 'unknown', contentVerified: false }];
  const details = { targetId, resourceName, accountId: api.accountId, status, registrarRecords, hostnames, changes };
  return { ...details, dnsMode: 'external', domain: hostname, inventoryStatus: 'complete', fingerprint: fingerprint({ details }), message: externalMessage({ hostname, resourceName, status, domain: attached, changes, registrarRecords }) };
}

/** The records the person must create at their own DNS provider: the routing CNAME to the Pages
 * project plus whatever TXT/HTTP validation Cloudflare already returned for the domain. */
function registrarRecordsFor({ resourceName, hostname, domain }, _options = {}) {
  const records = [{ type: 'CNAME', name: hostname, value: `${resourceName}.pages.dev` }];
  for (const data of [domain?.validation_data, domain?.verification_data]) {
    const record = validationRecord({ data });
    if (record) records.push(record);
  }
  return records;
}

function validationRecord({ data }, _options = {}) {
  if (!data || typeof data !== 'object') return undefined;
  if (typeof data.txt_name === 'string' && typeof data.txt_value === 'string') return { type: 'TXT', name: data.txt_name, value: data.txt_value };
  if (typeof data.http_url === 'string') return { type: 'HTTP', name: data.http_url, value: data.http_body ?? '' };
  return undefined;
}

function externalMessage({ hostname, resourceName, status, domain, changes, registrarRecords }, _options = {}) {
  const cname = registrarRecords.find(record => record.type === 'CNAME');
  const record = `${cname.type} ${cname.name} → ${cname.value}`;
  const error = domainErrorMessage({ domain });
  if (!changes.length) return `${hostname} is already attached to Pages project ${resourceName} with status ${status}. ${error ? `Cloudflare reports: ${error} ` : ''}The routing record at your DNS provider is ${record}.`;
  return `Attach ${hostname} to Pages project ${resourceName}. Create ${record} at your DNS provider; no DNS in this Cloudflare account changes.`;
}

function planHostname(input, _options = {}) {
  const bindings = planBindings(input);
  const dns = planDns({ ...input, records: input.inventory.records, zoneId: input.zone.id, preserveWorkerDns: input.targetId === 'cloudflare-workers' && bindings.owned });
  // Pages must be associated before DNS points at it. Conflicting records/bindings go first.
  const all = [...bindings.changes, ...dns.changes];
  const removals = all.filter(change => change.method === 'DELETE');
  const additions = [...bindings.changes, ...dns.changes].filter(change => change.method !== 'DELETE');
  return { hostname: input.hostname, status: all.length ? 'changes-required' : 'configured', certificateStatus: 'unknown', contentVerified: false,
    records: dns.records, dnsOwnership: dns.dnsOwnership, workerBindings: bindings.workerBindings, pagesBindings: bindings.pagesBindings, routes: bindings.routes, changes: [...removals, ...additions] };
}

/** Sort keys and inventory arrays so API response ordering alone cannot invalidate consent. */
function canonical({ value }, _options = {}) {
  if (Array.isArray(value)) return value.map(item => canonical({ value: item })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical({ value: value[key] })]));
  return value;
}
function fingerprint({ details }, _options = {}) {
  return createHash('sha256').update(JSON.stringify(canonical({ value: details }))).digest('hex');
}

/** An approval is a server-held capability, never a serializable confirmed:true input.
 * Reinspection happens BEFORE uploads/provisioning, so stale/unknown plans cause zero mutations. */
export async function assertDomainApproval(input, _options = {}) {
  const { api, kit, approval } = input;
  if (typeof approval?.authorize !== 'function') throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_CONFIRMATION_REQUIRED', message: `Review the exact domain preview for ${input.domain} and confirm it through deployment_execute_static_publish in chat. A request flag cannot approve DNS or binding changes.`, status: 409 });
  const plan = await previewDomains(input);
  if (plan.inventoryStatus !== 'complete') throw refusal({ kit, code: plan.errorCode, message: plan.message, status: 409 });
  if (approval.plan.fingerprint !== plan.fingerprint) throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_PLAN_STALE', message: `${input.domain} changed since review. Preview and confirm the new records, bindings and routes.`, status: 409 });
  if (!await approval.authorize({ fingerprint: plan.fingerprint, accountId: api.accountId })) throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_CONFIRMATION_REQUIRED', message: `Confirmation expired or does not match ${input.domain}. Preview and confirm again.`, status: 409 });
  return { ...plan, authorize: approval.authorize };
}

/** Older plans carry the requested hostname in the host list or only on the zone. */
function domainForCutover({ plan }, _options = {}) {
  return plan.domain ?? plan.hostnames?.[0]?.hostname ?? plan.zone?.name;
}

/** Apply only the verified, human-approved change list. No rollback or step journal by owner scope.
 * A failure remains partial and names all unfinished hostnames; rerun a fresh preview to resume. */
export async function applyDomains({ api, kit, plan, proof }, _options = {}) {
  const domain = domainForCutover({ plan });
  try {
    if (typeof plan.authorize !== 'function' || !await plan.authorize({ fingerprint: plan.fingerprint, accountId: api.accountId })) {
      throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_CONFIRMATION_REQUIRED', message: `${domain} needs a current human-confirmed preview. Preview and confirm again; no domain changes were applied.`, status: 409 });
    }
    // Uploads may take time. Verify the same approved write set again immediately before cutover.
    const current = await previewDomains({ api, kit, targetId: plan.targetId, resourceName: plan.resourceName, domain, ...(plan.zone ? { zoneId: plan.zone.id } : {}) });
    if (current.errorCode === 'CLOUDFLARE_ZONE_REQUIRED') throw refusal({ kit, code: current.errorCode, message: current.message, status: 409 });
    if (current.fingerprint !== plan.fingerprint) throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_PLAN_STALE', message: `${domain} changed while hosting uploaded. Preview and confirm the new state; no domain changes were applied.`, status: 409 });
    for (const change of plan.changes) await applyChange({ api, kit, change });
    return await pollDomains({ api, kit, plan, proof });
  } catch (error) {
    return failedCutover({ api, kit, plan, proof, error });
  }
}

async function applyChange({ api, kit, change }, _options = {}) {
  if (change.method === 'DELETE' && change.path.includes('/dns_records/')) {
    // Detaching a Worker Custom Domain can remove its DNS record for us. Re-read the collection
    // instead of blindly deleting a now-missing record, or deleting an ID changed concurrently.
    const path = change.path.slice(0, change.path.lastIndexOf('/'));
    const records = await api.list({ path });
    const current = records.find(record => record.id === change.before.id);
    if (!current) return;
    if (fingerprint({ details: current }) !== fingerprint({ details: change.before })) throw refusal({ kit, code: 'CLOUDFLARE_DOMAIN_PLAN_STALE', message: `${change.hostname} DNS record ${change.before.id} changed during cutover. Preview and confirm again.`, status: 409 });
  }
  await api.request({ path: change.path, method: change.method, ...(change.body ? { body: change.body } : {}) });
}

async function failedCutover({ api, kit, plan, proof, error }, _options = {}) {
  let states;
  try { states = await pollDomains({ api, kit, plan, proof }, { attempts: 1 }); }
  catch { states = plan.hostnames.map(({ hostname }) => ({ hostname, certificateStatus: 'unknown', contentVerified: false })); }
  return states.map(state => ({ ...state, status: state.status === 'ready' ? 'ready' : 'failed', operationFailed: true, errorCode: error.code ?? 'CLOUDFLARE_DOMAIN_FAILED',
    message: `${state.hostname}: ${error.message} Hosting is retained. Preview again to inspect and resume the unfinished domain changes.` }));
}

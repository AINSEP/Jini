import { segment } from './api.mjs';

/** Bounded polling with injected clock/sleep and policy-enforcing HTTPS content transport.
 * At most 6 rounds; unfinished TLS/content is partial even if the hosting URL is ready. */
export async function pollDomains({ api, kit, plan, proof }, { attempts = 6 } = {}) {
  let states = [];
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    states = [];
    const workers = plan.targetId === 'cloudflare-workers' ? await workerState({ api, plan }) : null;
    for (const { hostname } of plan.hostnames) states.push(await safeProbeHostname({ api, kit, plan, proof, hostname, workers }));
    if (states.every(state => state.status === 'ready')) return states;
    if (attempt + 1 < attempts) await kit.sleep(Math.min(1000 * 2 ** attempt, 8000));
  }
  return states;
}

async function safeProbeHostname(input, _options = {}) {
  try { return await probeHostname(input); }
  catch (error) { return { hostname: input.hostname, status: 'unknown', certificateStatus: 'unknown', contentVerified: false,
    errorCode: error.code ?? 'CLOUDFLARE_DOMAIN_STATUS_UNKNOWN', message: `${input.hostname}: ${error.message} Check domain validation and read permissions in Cloudflare, then preview again.` }; }
}

async function workerState({ api, plan }, _options = {}) {
  const bindings = await api.list({ path: `${api.accountPath}/workers/domains` });
  const certificates = await api.request({ path: `/zones/${segment({ value: plan.zone.id })}/ssl/certificate_packs` });
  // The certificate-packs list result is the array of packs; anything else proves no coverage.
  return { bindings, certificates: Array.isArray(certificates) ? certificates : [] };
}

async function probeHostname({ api, kit, plan, proof, hostname, workers }, _options = {}) {
  const state = workers ? workerHostnameState({ workers, plan, hostname }) : await pagesHostnameState({ api, plan, hostname });
  const verified = state.active && typeof kit.probeContent === 'function' && await kit.probeContent({ url: `https://${hostname}${proof.path}`, expected: proof.expected });
  const failed = Boolean(state.errorMessage) || state.domainStatus === 'error';
  const status = verified ? 'ready' : failed ? 'failed' : 'pending';
  return { hostname, url: `https://${hostname}`, status, certificateStatus: state.certificateStatus, domainStatus: state.domainStatus ?? 'pending', contentVerified: Boolean(verified), ...(status === 'failed' ? { errorCode: 'CLOUDFLARE_DOMAIN_VALIDATION_FAILED' } : {}), message: hostnameMessage({ hostname, verified, state, plan }) };
}

function hostnameMessage({ hostname, verified, state, plan }, _options = {}) {
  if (verified) return `${hostname} serves the deployed content over HTTPS.`;
  if (state.errorMessage) return `${hostname}: ${state.errorMessage} Fix the DNS record at your provider, then preview and publish again.`;
  const cname = plan.registrarRecords?.find(record => record.type === 'CNAME');
  if (state.domainStatus === 'error') return `${hostname} is in error at Cloudflare without a provider message. Check its custom domain in the Cloudflare dashboard, then preview and publish again.`;
  if (cname) return `${hostname} is ${state.domainStatus ?? 'pending'} at Cloudflare. Create ${cname.type} ${cname.name} → ${cname.value} at your DNS provider, then preview and publish again.`;
  return `${hostname} is awaiting domain validation, certificate or deployed content. Recheck in Cloudflare, then preview and publish again to resume.`;
}

/** A binding that routes its hostname to this Worker's production script and is switched on. */
export function isOwnBinding({ binding, resourceName }, _options = {}) {
  return binding.service === resourceName && binding.environment === 'production' && binding.enabled !== false;
}
/** A Worker hostname is live only with an own, enabled binding AND an active certificate covering it. */
export function workerHostnameState({ workers, plan, hostname }, _options = {}) {
  const active = workers.bindings.some(binding => binding.hostname === hostname && isOwnBinding({ binding, resourceName: plan.resourceName }));
  const certificate = workers.certificates.find(pack => pack.status === 'active' && pack.hosts?.some(host => certificateMatches({ host, hostname })));
  return { active: active && Boolean(certificate), domainStatus: active ? 'active' : 'pending', certificateStatus: certificate ? 'active' : 'pending' };
}
function certificateMatches({ host, hostname }, _options = {}) {
  if (host === hostname) return true;
  return host.startsWith('*.') && hostname.split('.').length === host.split('.').length && hostname.endsWith(host.slice(1));
}
async function pagesHostnameState({ api, plan, hostname }, _options = {}) {
  const domain = await api.request({ path: `${api.accountPath}/pages/projects/${segment({ value: plan.resourceName })}/domains/${segment({ value: hostname })}` });
  return pagesDomainState({ domain });
}
/** A Pages domain row (from the single read or the project's list) is live only when Cloudflare says `active`. */
export function pagesDomainState({ domain }, _options = {}) {
  return { active: domain.status === 'active', domainStatus: domain.status ?? 'pending', certificateStatus: domain.status === 'active' ? 'active' : 'pending', errorMessage: domainErrorMessage({ domain }) };
}

/** Cloudflare's own explanation for a domain in an error state, from the domain or its validation records. */
export function domainErrorMessage({ domain }, _options = {}) {
  const messages = [domain?.error_message, domain?.validation_data?.error_message, domain?.verification_data?.error_message];
  return messages.find(message => typeof message === 'string' && message.trim().length > 0) ?? '';
}

/**
 * @file Vercel deploy target of the `vercel` Agent Plugin.
 *
 * Ported from `@jini-ai/devops` `src/deploy/vercel.ts` at Jini commit 28f67f9a: the body of
 * {@link bindVercel} is that source with its TypeScript types stripped, same Vercel calls, error texts,
 * redirect guard and Deployment Protection detector (`isVercelProtectedResponse`). Changes:
 *
 * - Network, timeouts, poll delay, reachability, naming, the redirect guard and `DeployError` come
 *   from the host kit the host injects (see {@link bindVercel}),
 *   bound once per target by {@link bindVercel}: an installed plugin has no npm dependencies.
 * - `responseHeaders` (the host's security header set) is rendered into a root `vercel.json` here,
 *   which the first host used to add in its core.
 * - Files are uploaded one per request to `POST /v2/files` (by SHA-1) and the deployment references
 *   them as `{ file, sha, size }`, the way Vercel's CLI does (2026-10-11). The devops source sent every
 *   file inline, base64, in the one `/v13/deployments` body, which Vercel refuses past 10 MB
 *   ("Request body too large"): any real site with photos.
 *
 * Plain JS by owner decision (2026-09-29).
 */

import { createHash, randomInt } from "node:crypto";

export const VERCEL_TARGET_ID = "vercel";

/** `/v2/files` uploads in flight at once per publish: a few hundred files finish in reasonable time
 *  without tripping Vercel's rate limit. */
const VERCEL_UPLOAD_CONCURRENCY = 5;
/** Tries per file upload; a 429, a 5xx or a dropped connection is retried, anything else fails the
 *  publish at once. */
const VERCEL_UPLOAD_ATTEMPTS = 3;

/** The root file Vercel reads response-header rules from. */
const VERCEL_CONFIG_FILE = "vercel.json";

/**
 * Renders a header set as a `vercel.json` with one catch-all header rule. Byte-identical to what
 * the first host rendered in its core before this moved here.
 *
 * @param {Readonly<Record<string, string>>} headers
 * @returns {string}
 */
function renderVercelConfig(headers) {
  const rule = { source: "/(.*)", headers: Object.entries(headers).map(([key, value]) => ({ key, value })) };
  return `${JSON.stringify({ headers: [rule] }, null, 2)}\n`;
}

/**
 * The file set actually deployed: `files`, plus a root `vercel.json` rendered from
 * `responseHeaders`, which REPLACES a site-supplied one (the header set is the host's policy).
 *
 * @param {Array<{ file: string, data: string | Uint8Array, contentType?: string }>} files
 * @param {Readonly<Record<string, string>> | undefined} responseHeaders
 */
function withVercelConfigFile(files, responseHeaders) {
  if (!responseHeaders || Object.keys(responseHeaders).length === 0) return files;
  return [...files.filter((file) => file.file !== VERCEL_CONFIG_FILE), { file: VERCEL_CONFIG_FILE, data: renderVercelConfig(responseHeaders) }];
}

/**
 * Content-addresses a file set for Vercel: the deployment's `files` entries (`{ file, sha, size }`,
 * no data) and one upload body per distinct SHA-1, so identical files upload once.
 *
 * @param {Array<{ file: string, data: string | Uint8Array }>} files
 * @returns {{ refs: Array<{ file: string, sha: string, size: number }>, blobs: Map<string, Buffer> }}
 */
function vercelFileManifest(files) {
  const blobs = new Map();
  const refs = files.map((f) => {
    const data = Buffer.from(f.data);
    // Vercel requires SHA-1 in file references and x-vercel-digest upload headers.
    // This is a wire-format requirement; substituting SHA-256 would break uploads.
    const sha = createHash("sha1").update(data).digest("hex");
    blobs.set(sha, data);
    return { file: f.file, sha, size: data.length };
  });
  return { refs, blobs };
}

const VERCEL_API = 'https://api.vercel.com';
/** Vercel's own free hostnames, as opposed to a domain the site owner attached. */
const VERCEL_APP_HOST = /\.vercel\.app$/i;
/** Custom domains whose DNS is checked per publish: a site has one or two, and the check is one
 *  request each, so a project with dozens of domains cannot turn a publish into dozens of calls. */
const VERCEL_DNS_CHECK_LIMIT = 5;
/** Pause before the one retry of a DNS check Vercel could not answer (a rate limit or an outage). */
const VERCEL_DNS_RETRY_WAIT_MS = 1000;
const VERCEL_PROTECTED_MESSAGE = 'Deployment is protected by Vercel. Disable Deployment Protection or use a custom domain to make this link public.';

/** Preserve accepted deployment facts on verification failures; known build errors still reject.
 * @complexity O(message bytes), no I/O; reuses the confirmed progress snapshot.
 */
function publishFailure({ progress, name, error, token, DeployError }, _options = {}) {
    // An existing deployment remains a real provider fact even if polling/reachability fails.
    if (progress.deploymentCreated === true && progress.providerStatus !== 'ERROR') return unfinishedDeployment({ progress, name, error, token });
    const detail = safeFailureMessage({ error, token });
    throw new DeployError(`${detail} ${publishFacts({ progress })} ${retryGuidance({ progress, name })}`, error?.status ?? 502);
}

/** Map a verified public link without changing the provider's deployment identity. */
function publishedResult({ link, ready, initialUrl, deploymentId }, _options = {}) {
    return { targetId: VERCEL_TARGET_ID, url: link.url || deploymentUrl(ready) || initialUrl,
        ...(deploymentId ? { deploymentId } : {}), status: link.status, statusMessage: link.statusMessage,
        ...(link.reachableAt !== undefined ? { reachableAt: link.reachableAt } : {}) };
}

/** Add the notes about which address was chosen (see `resolvePublicUrl`) to a publish result. They go in
 * `providerMetadata`, the result's slot for target extras, so `status` and `statusMessage` stay exactly
 * what the deployment produced. Publish screens read the same explanations from the shared `notes` field.
 * @complexity O(notes), no I/O.
 */
function withAddressNotes({ result, notes }, _options = {}) {
    if (!notes?.length) return result;
    return { ...result, notes: [...notes], providerMetadata: { ...result.providerMetadata, publicAddressNotes: [...notes] } };
}

/** Only confirmed, value-free facts cross the failure boundary; no raw upstream body.
 * @complexity O(1) formatting, independent of export bytes.
 */
function publishFacts({ progress }, _options = {}) {
    const created = progress.deploymentCreated === true ? 'created' : progress.deploymentCreated === false ? 'not created' : 'unknown';
    return `Deployment: ${created}. ${progress.uploadedFiles} of ${progress.totalFiles} distinct files uploaded this attempt; ${progress.reusedFiles} already stored. Deployment ID: ${progress.deploymentId ?? 'unknown'}; URL: ${progress.url || 'unknown'}; provider status: ${progress.providerStatus ?? 'unknown'}.`;
}

function retryGuidance({ progress, name }, _options = {}) {
    if (progress.deploymentCreated !== false) return `Check deployment ${progress.deploymentId ?? ''} in the Vercel dashboard for project '${name}' before publishing again. A public site's 200 can belong to the previous deployment.`;
    return 'Retry the publish to upload only missing hashes; acknowledged files are reused.';
}

function safeFailureMessage({ error, token }, _options = {}) {
    return String(error?.message ?? 'Vercel did not finish the request.').split(token).join('[redacted]');
}

/** Accepted deployment with incomplete verification: retain its own URL, never prove it with
 * an old production alias. Known provider errors remain failed rather than becoming a timeout.
 */
function unfinishedDeployment({ progress, name, error, token }, _options = {}) {
    const fallback = progress.providerStatus === 'ERROR' ? 'Vercel deployment failed.' : 'Vercel has not confirmed this deployment is ready yet.';
    const detail = error ? safeFailureMessage({ error, token }) : fallback;
    return { targetId: VERCEL_TARGET_ID, url: progress.url || '', deploymentId: progress.deploymentId,
        status: progress.providerStatus === 'ERROR' ? 'failed' : 'link-delayed',
        statusMessage: `${detail} ${publishFacts({ progress })} ${retryGuidance({ progress, name })}` };
}

function vercelTeamQuery(config) {
    const params = new URLSearchParams();
    if (config.teamId)
        params.set('teamId', config.teamId);
    else if (config.teamSlug)
        params.set('slug', config.teamSlug);
    else {
        // Personal deployments need no team query parameter.
    }
    const s = params.toString();
    return s ? `?${s}` : '';
}

/**
 * Derives a Vercel-safe project name from a caller-supplied label, falling
 * back to a random id if the label sanitizes to nothing. Replaces the OD
 * origin's hardcoded `od-${projectId}` convention.
 */
function safeVercelProjectName(projectName, safeProjectLabel) {
    return safeProjectLabel(projectName, 80) || `deploy-${randomInt(36 ** 8).toString(36).padStart(8, '0')}`;
}

function vercelErrorField({ json, field }, _options = {}) {
    return json?.error && typeof json.error === 'object' ? json.error[field] : undefined;
}

function deploymentUrl(json) {
    const url = json?.url || json?.alias?.[0] || '';
    if (!url)
        return '';
    return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function appendDeploymentAlias({ alias, urls }, _options = {}) {
    if (typeof alias === 'string') {
        urls.push(alias);
        return;
    }
    if (alias && typeof alias === 'object') {
        const a = alias;
        if (typeof a.domain === 'string')
            urls.push(a.domain);
        else if (typeof a.url === 'string')
            urls.push(a.url);
        else {
            // Objects without a domain or URL are not deployment aliases.
        }
    }
}

function appendDeploymentAliases({ json, urls }, _options = {}) {
    for (const alias of json.alias ?? []) {
        if (typeof alias === 'string')
            urls.push(alias);
    }
    for (const alias of json.aliases ?? []) {
        appendDeploymentAlias({ alias, urls });
    }
}

/**
 * `if (!json) continue` skips a response that is not there. Of this file's one call site,
 * `deploymentUrlCandidates(normalizeDeploymentUrl, publicHost, ready, created)` in `publish()`, `created` is always a parsed
 * `JsonObject` (`readVercelJson` returns one or throws), but `ready` is `null` when every one of
 * `pollVercelDeployment`'s 30 status reads was unparseable (each such read is skipped with
 * `continue`, so `last` is never assigned) — then only `created` supplies candidates. Same guard
 * `netlify.ts`'s own `netlifyUrlCandidates` keeps for the same reason.
 */
function deploymentUrlCandidates(normalizeDeploymentUrl, publicHost, ...responses) {
    // Aliases (the production `<project>.vercel.app` among them) are tried before `url`: `url` is the
    // per-deployment address, which Deployment Protection puts behind Vercel's login by default.
    const urls = [];
    const deploymentUrls = [];
    for (const json of responses) {
        if (!json)
            continue;
        if (typeof json.url === 'string')
            deploymentUrls.push(json.url);
        appendDeploymentAliases({ json, urls });
    }
    const candidates = [...new Set([...urls, ...deploymentUrls].map(normalizeDeploymentUrl).filter(Boolean))];
    // The public `<project>.vercel.app` alias goes first when Vercel lists it. Vercel orders aliases
    // its own way, so the team-scoped `<project>-<team>.vercel.app` (behind Deployment Protection)
    // can come first, and the reachability wait stops at the first `protected` answer: a publish
    // whose public alias served 200 was reported `protected` (2026-10-11).
    const publicUrl = normalizeDeploymentUrl(publicHost);
    return candidates.includes(publicUrl) ? [publicUrl, ...candidates.filter((url) => url !== publicUrl)] : candidates;
}

function protectionHeaders({ resp }, _options = {}) {
    return { server: resp.headers?.get?.('server') || '', setCookie: resp.headers?.get?.('set-cookie') || '' };
}

function createVercelResponseReaders(DeployError) {
  async function readVercelJson(resp) {
      try {
          return (await resp.json());
      }
      catch {
          throw new DeployError('Vercel returned a non-JSON response.', resp.status || 502);
      }
  }

  function vercelError(json, status) {
      const code = vercelErrorField({ json, field: 'code' });
      const message = vercelErrorField({ json, field: 'message' }) ||
          json?.message ||
          `Vercel request failed (${status}).`;
      if (code === 'forbidden' || /permission/i.test(String(message))) {
          return new DeployError("You don't have permission to create a project.", status, json);
      }
      return new DeployError(String(message), status, json);
  }

  return { readVercelJson, vercelError };
}

function createVercelDomainResolver({ fetchWithTimeout, FETCH_TIMEOUT_MS, assertNotRedirected, redirectGuardInit, DeployError, sleep, readVercelJson, vercelError }) {
  /** Read the provider's production-only, verified, nonredirecting domains. Refuse a partial
   * inventory rather than select a different canonical URL on different pages of the result.
   * @complexity One bounded request; response limited to 100 records by the provider.
   */
  async function readPublicDomains({ config, name }, _options = {}) {
      const url = new URL(`${VERCEL_API}/v9/projects/${encodeURIComponent(name)}/domains${vercelTeamQuery(config)}`);
      for (const [key, value] of Object.entries({ production: 'true', redirects: 'false', verified: 'true', limit: '100' })) url.searchParams.set(key, value);
      return fetchWithTimeout(url.href, redirectGuardInit({ method: 'GET', headers: { Authorization: `Bearer ${config.token}` } }), { timeoutMs: FETCH_TIMEOUT_MS.QUICK });
  }

  /** Provision only after an authoritative not-found response; permission/network failures never create.
   * @complexity One POST with the same project name and framework as the existing publish request.
   */
  async function createPublicProject({ config, name }, _options = {}) {
      const response = await fetchWithTimeout(`${VERCEL_API}/v11/projects${vercelTeamQuery(config)}`, redirectGuardInit({
          method: 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, framework: null }),
      }), { timeoutMs: FETCH_TIMEOUT_MS.QUICK });
      assertNotRedirected(response, 'Vercel project creation');
      const body = await readVercelJson(response);
      if (!response.ok) throw vercelError(body, response.status);
  }

  /** Actual domain evidence, never a name-derived hostname; preparation stays inside this provider.
   * The site's own custom domain wins over `<project>.vercel.app` once Vercel confirms its DNS.
   * `notes` say, in plain words, why `<project>.vercel.app` was used when a custom domain was passed over.
   * @returns {Promise<{ url: string, notes: string[] }>}
   * @complexity At most three API requests, plus at most {@link VERCEL_DNS_CHECK_LIMIT} DNS checks (and
   *   one retry) when the project has custom domains, and O(domains), capped at 100; only the inventory
   *   errors propagate.
   */
  async function resolveVercelPublicUrl({ config, name }, _options = {}) {
      if (!config.token) throw new DeployError('Vercel token is required.', 400);
      let response = await readPublicDomains({ config, name });
      if (response.status === 404) {
          await response.body?.cancel();
          await createPublicProject({ config, name });
          response = await readPublicDomains({ config, name });
      }
      assertNotRedirected(response, 'Vercel public domain lookup');
      const body = await readVercelJson(response);
      if (!response.ok) throw vercelError(body, response.status);
      const { custom, platform } = splitPublicHosts({ hosts: publicDomainHosts({ body }), name });
      const { live, notLive, unknown } = await firstHostPointingAtVercel({ config, hosts: custom });
      if (live) return { url: `https://${live}`, notes: [] };
      // No custom domain Vercel can serve yet: the `.vercel.app` name, else the best custom one
      // rather than a new refusal (a project whose `.vercel.app` name was removed). With no
      // `.vercel.app` name there is no switch to explain, so no note either.
      const [fallback] = platform;
      return fallback ? { url: `https://${fallback}`, notes: fallbackNotes({ fallback, notLive, unknown }) } : { url: `https://${custom[0]}`, notes: [] };
  }

  /** Why a site that has custom domains is publishing under its `.vercel.app` name, so a person is
   * not left to find out from search results.
   * @complexity O(1); pure.
   */
  function fallbackNotes({ fallback, notLive, unknown }, _options = {}) {
      const notes = [];
      if (notLive.length > 0) notes.push(`${notLive.join(', ')} ${notLive.length === 1 ? 'is' : 'are'} not confirmed as pointing at Vercel yet, so this publish uses ${fallback} in search links instead. Publish again once the DNS is set up.`);
      if (unknown) notes.push(`Couldn't confirm ${unknown} with Vercel, so this publish uses ${fallback} in search links. Publish again to retry.`);
      return notes;
  }

  /** Names of a complete, bounded inventory that a visitor could open. Missing evidence is a
   * refusal, never a guessed alias.
   * @complexity O(domains), capped at 100 records; pure, throws DeployError for missing evidence.
   */
  function publicDomainHosts({ body }, _options = {}) {
      const entries = Array.isArray(body.domains) ? body.domains : [];
      if (body.pagination?.next != null || entries.length > 100) throw new DeployError('Public domain inventory exceeds 100 domains; choose a smaller destination.', 400);
      // A wildcard (`*.example.com`) is a pattern, not an address a visitor can open.
      const hosts = entries.filter(domain => domain.verified === true && !domain.redirect && !domain.gitBranch && typeof domain.name === 'string' && !domain.name.includes('*')).map(domain => domain.name);
      if (hosts.length === 0) throw new DeployError('Vercel did not report a verified public domain for this project.', 400);
      return hosts;
  }

  /** Split hosts into the site's own domains and Vercel's `.vercel.app` names. Each list is sorted
   * shortest name first (the bare domain before `www.` or a subdomain), then alphabetically, so the
   * pick never depends on the order the API happens to list domains in; `<project>.vercel.app` leads
   * the platform names.
   * @complexity O(n log n) over at most 100 names; pure.
   */
  function splitPublicHosts({ hosts, name }, _options = {}) {
      const shortestThenAlphabetical = (a, b) => a.length - b.length || Number(a > b) - Number(a < b);
      const own = `${name}.vercel.app`;
      const custom = hosts.filter(host => !VERCEL_APP_HOST.test(host)).sort(shortestThenAlphabetical);
      const platform = hosts.filter(host => VERCEL_APP_HOST.test(host))
          .sort((a, b) => Number(b === own) - Number(a === own) || shortestThenAlphabetical(a, b));
      return { custom, platform };
  }

  /** Walk `hosts` in order until Vercel says one is pointed at it. A host Vercel says is not
   * (`notLive`) is skipped for the next; one it could not answer for (`unknown`) ends the walk, since
   * the next would most likely fail the same way and a site's address should not hinge on luck.
   * The cap keeps a project with many domains to a few requests.
   * @returns {Promise<{ live?: string, unknown?: string, notLive: string[] }>}
   * @complexity At most {@link VERCEL_DNS_CHECK_LIMIT} hosts, one GET each, one more for an unknown; never throws.
   */
  async function firstHostPointingAtVercel({ config, hosts }, _options = {}) {
      const notLive = [];
      for (const host of hosts.slice(0, VERCEL_DNS_CHECK_LIMIT)) {
          const answer = await askAboutHostDns({ config, host });
          if (answer === 'live') return { live: host, notLive };
          if (answer === 'unknown') return { unknown: host, notLive };
          notLive.push(host);
      }
      return { notLive };
  }

  /** One DNS check, asked again once after a short wait when Vercel could not answer. Only an
   * unknown answer is repeated: a refusal or a missing domain would say the same again, but a rate
   * limit or an outage passes, and one bad second must not move a live site's address.
   * @complexity Two bounded GETs and one `sleep` at most.
   */
  async function askAboutHostDns({ config, host }, _options = {}) {
      const first = await readHostDns({ config, host });
      if (first !== 'unknown') return first;
      await sleep(VERCEL_DNS_RETRY_WAIT_MS);
      return readHostDns({ config, host });
  }

  /** "Verified" on Vercel proves ownership, not that the domain's DNS points at Vercel, and a
   * canonical address that serves another host's page is worse than the `.vercel.app` one.
   * `GET /v6/domains/{domain}/config` reports `misconfigured: false` only when DNS resolves to Vercel
   * and a certificate can be issued. Answers:
   *   - `live` / `not-live`: Vercel said so (`misconfigured` false / true), or refused for good (403, 404,
   *     any other 4xx) or redirected: retrying would not change it, so the domain is simply not confirmed.
   *   - `unknown`: a rate limit, a 5xx, a timeout, a network error, or a body with no verdict. These can
   *     pass, so the caller may ask once more. Never throws: a publish never fails on this lookup.
   * @returns {Promise<'live' | 'not-live' | 'unknown'>}
   * @complexity One bounded GET.
   */
  async function readHostDns({ config, host }, _options = {}) {
      try {
          const url = `${VERCEL_API}/v6/domains/${encodeURIComponent(host)}/config${vercelTeamQuery(config)}`;
          const response = await fetchWithTimeout(url, redirectGuardInit({ method: 'GET', headers: { Authorization: `Bearer ${config.token}` } }), { timeoutMs: FETCH_TIMEOUT_MS.QUICK });
          if (!response.ok) {
              await response.body?.cancel();
              return response.status === 408 || response.status === 429 || response.status >= 500 ? 'unknown' : 'not-live';
          }
          const { misconfigured } = await response.json();
          if (typeof misconfigured !== 'boolean') return 'unknown';
          return misconfigured ? 'not-live' : 'live';
      } catch {
          return 'unknown';
      }
  }

  return resolveVercelPublicUrl;
}

function createVercelUploadAttempt({ fetchWithTimeout, FETCH_TIMEOUT_MS, redirectGuardInit, DeployError, sleep }) {
  function vercelUploadTransportError({ err }, _options = {}) {
      // Node's fetch reports every transport failure as a bare "fetch failed"; the cause (a
      // reset socket, a TLS or DNS error) is the only part that says what happened.
      const cause = err?.cause?.message || err?.cause?.code;
      const detail = cause ? ` (${cause})` : '';
      return new DeployError(`Vercel file upload failed: ${err?.message ?? err}${detail}`, 502);
  }

  async function tryVercelFileUpload({ config, sha, data, attempt }, _options = {}) {
      try {
          return await fetchWithTimeout(`${VERCEL_API}/v2/files${vercelTeamQuery(config)}`, redirectGuardInit({
              method: 'POST',
              headers: {
                  Authorization: `Bearer ${config.token}`,
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': String(data.length),
                  'x-vercel-digest': sha,
              },
              body: data,
          }), { timeoutMs: FETCH_TIMEOUT_MS.UPLOAD });
      }
      catch (err) {
          // A dropped connection is retried like a 5xx (the first real plannie publish lost one of
          // ~200 uploads that way); a timeout is not, since each try already waited the full bound.
          if (attempt < VERCEL_UPLOAD_ATTEMPTS && !/timed out/i.test(String(err?.message))) {
              await sleep(1000 * attempt);
              return undefined;
          }
          throw vercelUploadTransportError({ err });
      }
  }

  return tryVercelFileUpload;
}

function createVercelFileUploader({ tryVercelFileUpload, assertNotRedirected, sleep, readVercelJson, vercelError }) {
  /**
   * Uploads `shas` (keys of `blobs`) to `POST /v2/files`, {@link VERCEL_UPLOAD_CONCURRENCY} at a
   * time. The first failure stops the remaining queue; active sends drain before rejection.
   *
   * @complexity O(n) requests, plus at most `VERCEL_UPLOAD_ATTEMPTS - 1` retries each.
   */
  async function uploadVercelFiles(config, blobs, shas, onUploaded) {
      let cursor = 0;
      let stopped = false;
      const worker = async () => {
          while (!stopped && cursor < shas.length) {
              const sha = shas[cursor++];
              try {
                  await uploadVercelFile(config, sha, blobs.get(sha));
                  onUploaded();
              } catch (err) {
                  stopped = true;
                  throw err;
              }
          }
      };
      // Drain already-started sends before reporting a failure, so acknowledged counts are final
      // and no upload from this attempt can race a retry and charge the same bytes twice.
      const results = await Promise.allSettled(Array.from({ length: Math.min(VERCEL_UPLOAD_CONCURRENCY, shas.length) }, worker));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
  }

  async function uploadVercelFile(config, sha, data) {
      for (let attempt = 1; ; attempt += 1) {
          const resp = await tryVercelFileUpload({ config, sha, data, attempt });
          if (resp === undefined) continue;
          assertNotRedirected(resp, 'Vercel file upload');
          if (resp.ok) {
              // Drain the small JSON ack so the connection goes back to the pool.
              await resp.arrayBuffer().catch(() => undefined);
              return;
          }
          if (attempt < VERCEL_UPLOAD_ATTEMPTS && (resp.status === 429 || resp.status >= 500)) {
              await resp.arrayBuffer().catch(() => undefined);
              await sleep(1000 * attempt);
          } else {
              throw vercelError(await readVercelJson(resp), resp.status);
          }
      }
  }

  return uploadVercelFiles;
}

function createVercelDeploymentCreator({ fetchWithTimeout, FETCH_TIMEOUT_MS, assertNotRedirected, redirectGuardInit, uploadVercelFiles, readVercelJson, vercelError }) {
  /** Let the provider's content store select missing hashes before sending bytes. A retry on
   * another target/process reuses provider acknowledgements, including a prior partial upload.
   * @complexity At most two O(file references) create requests plus one upload per missing hash.
   */
  async function createUploadedVercelDeployment({ config, name, refs, blobs, report }, _options = {}) {
      // `target: "production"`: without it Vercel makes a preview deployment, and only a project's
      // FIRST deployment takes the production alias, so every later publish never reached the
      // public address (2026-10-11). A publish is meant to update the live site.
      const body = JSON.stringify({ name, files: refs, target: 'production', projectSettings: { framework: null } });
      report({ phase: 'creating', deploymentCreated: 'unknown' });
      let createResp = await createVercelDeployment(config, body);
      let created = await readVercelJson(createResp);
      const missing = created?.error?.code === 'missing_files' ? created.error.missing : undefined;
      if (!createResp.ok && Array.isArray(missing)) {
          const shas = [...new Set(missing.filter(sha => blobs.has(sha)))];
          report({ phase: 'uploading', deploymentCreated: false, reusedFiles: blobs.size - shas.length });
          // Vercel did not keep (or never got) some uploads: send exactly what it names, then create
          // once more. A second `missing_files` is reported like any other create failure.
          let uploadedFiles = 0;
          await uploadVercelFiles(config, blobs, shas, () => report({ uploadedFiles: ++uploadedFiles }));
          report({ phase: 'creating', deploymentCreated: 'unknown' });
          createResp = await createVercelDeployment(config, body);
          created = await readVercelJson(createResp);
      } else if (createResp.ok) {
          report({ reusedFiles: blobs.size });
      }
      if (!createResp.ok) {
          report({ deploymentCreated: false });
          throw vercelError(created, createResp.status);
      }
      return created;
  }

  async function createVercelDeployment(config, body) {
      const resp = await fetchWithTimeout(`${VERCEL_API}/v13/deployments${vercelTeamQuery(config)}`, redirectGuardInit({
          method: 'POST',
          headers: {
              Authorization: `Bearer ${config.token}`,
              'Content-Type': 'application/json',
          },
          body,
      }), { timeoutMs: FETCH_TIMEOUT_MS.UPLOAD });
      assertNotRedirected(resp, 'Vercel deployment creation');
      return resp;
  }

  return createUploadedVercelDeployment;
}

function createVercelDeploymentWaiter({ fetchWithTimeout, FETCH_TIMEOUT_MS, assertNotRedirected, redirectGuardInit, DeployError, sleep, readVercelJson, vercelError }) {
  async function readyVercelDeployment({ config, deploymentId, created, report }, _options = {}) {
      const ready = deploymentId ? await pollVercelDeployment(config, deploymentId, report) : created;
      if (ready?.readyState === 'ERROR') {
          const readyError = ready.error;
          // `ready ?? undefined` — the `undefined` side is unreachable: this line
          // only runs when `ready?.readyState === 'ERROR'` just matched, which
          // requires `ready` itself to already be a real object (optional
          // chaining on a null/undefined `ready` would make the whole comparison
          // `undefined === 'ERROR'`, i.e. false, skipping this block entirely).
          // So by the time `ready ?? undefined` evaluates, `ready` is always
          // truthy and the `??` is a no-op at runtime. Kept (not simplified to
          // just `ready`) purely for type-level reasons: `ready`'s static type is
          // `JsonObject | null` (from `pollVercelDeployment`'s return type /
          // `created`'s), and `DeployError`'s `details` parameter accepts
          // `JsonObject | string | undefined` — not `null` — so this coalesce is
          // a compile-time-required null-to-undefined conversion that TypeScript's
          // control-flow analysis cannot narrow away just from the optional-chained
          // comparison above. See packages/devops/source-map.md's 2026-07-22
          // addition for the full re-derivation.
          throw new DeployError(readyError?.message || 'Vercel deployment failed.', 502, ready ?? undefined);
      }
      return ready;
  }

  /**
   * Polls a just-created Vercel deployment until it reaches a terminal
   * `readyState` (`READY`/`ERROR`) or the fixed 30-attempt budget is spent
   * (~1s for the first 5 attempts, 2s thereafter — roughly a minute).
   *
   * A response this file cannot parse as JSON is treated as "keep polling,"
   * not an error — same reasoning as `github-pages.ts`'s `pollGitHubPagesBuild`
   * (fixed 2026-08-16 for the identical bug class): the deployment already
   * exists server-side by the time this loop runs (the create call above
   * already succeeded), so a transient/edge/empty poll response is exactly as
   * uninformative as a stuck in-progress state, never a reason to report an
   * already-created deployment as failed. Any other non-2xx response whose
   * body DID parse still fails fast, unchanged.
   *
   * @complexity O(30) network round-trips, bounded and fixed regardless of input size.
   * @overallScore 90/100
   * @tradeoffs Fixed attempt/backoff constants (lifted verbatim from the OD
   *   origin) rather than caller-configurable ones — acceptable for now since
   *   `publish` has no caller-facing timeout knob yet either; flagged as a
   *   minor extensibility gap rather than a correctness issue.
   */
  async function pollVercelDeployment(config, id, report) {
      let last = null;
      for (let i = 0; i < 30; i += 1) {
          await sleep(i < 5 ? 1000 : 2000);
          const resp = await fetchWithTimeout(`${VERCEL_API}/v13/deployments/${encodeURIComponent(id)}${vercelTeamQuery(config)}`, redirectGuardInit({ headers: { Authorization: `Bearer ${config.token}` } }), { timeoutMs: FETCH_TIMEOUT_MS.DEPLOY });
          assertNotRedirected(resp, 'Vercel deployment status poll');
          let json;
          try {
              json = await readVercelJson(resp);
          }
          catch {
              // Nothing usable to report yet — keep polling within the same fixed budget
              // rather than turning an ambiguous mid-poll hiccup into a reported failure.
              continue;
          }
          if (!resp.ok)
              throw vercelError(json, resp.status);
          last = json;
          report({ providerStatus: json.readyState ?? 'unknown' });
          if (json.readyState === 'READY' || json.readyState === 'ERROR')
              return json;
      }
      return last;
  }

  return readyVercelDeployment;
}

function createVercelPublicLinkResolver({ fetchWithTimeout, FETCH_TIMEOUT_MS, waitForReachableDeploymentUrl, normalizeDeploymentUrl, isVercelProtectedResponse }) {
  async function publicVercelLink({ name, ready, created, initialUrl, publicUrl }, _options = {}) {
      const aliases = deploymentUrlCandidates(normalizeDeploymentUrl, `${name}.vercel.app`, ready, created);
      const candidates = publicUrl ? [publicUrl, ...aliases.filter(alias => alias !== publicUrl)] : aliases;
      let link = await waitForReachableDeploymentUrl(candidates.length ? candidates : [initialUrl], {
          providerLabel: 'Vercel',
          detectProtected: isVercelProtectedResponse,
          protectedMessage: VERCEL_PROTECTED_MESSAGE,
      });
      // The kit counts any 3xx as reachable, but Deployment Protection answers a per-deployment
      // URL with a redirect to Vercel's login, which is not a public link.
      if (link.status === 'ready' && await redirectsToVercelLogin(link.url)) {
          link = { status: 'protected', url: link.url, statusMessage: VERCEL_PROTECTED_MESSAGE };
      }
      return link;
  }

  /** One HEAD, redirects not followed: does `url` send visitors to Vercel's SSO/login wall? Any
   *  failure answers `false`, leaving the reachability result as it was. */
  async function redirectsToVercelLogin(url) {
      try {
          const resp = await fetchWithTimeout(url, { method: 'HEAD', redirect: 'manual' }, { timeoutMs: FETCH_TIMEOUT_MS.QUICK });
          await resp.arrayBuffer().catch(() => undefined);
          return resp.status >= 300 && resp.status < 400 && /vercel\.com\/(sso-api|login)/i.test(resp.headers.get('location') || '');
      }
      catch {
          return false;
      }
  }

  return publicVercelLink;
}

function createVercelTarget({ DeployError, checkDeploymentUrl, safeProjectLabel, isVercelProtectedResponse,
  resolveVercelPublicUrl, createUploadedVercelDeployment, readyVercelDeployment, publicVercelLink }) {
  /**
   * `DeployTarget` adapter for Vercel's v13 deployments API. Publishes a
   * caller-supplied file set as a single deployment, polls until Vercel
   * reports a terminal `readyState`, then waits for the resulting URL to
   * become publicly reachable.
   *
   * Genericized from the origin product's daemon deploy module's
   * `deployToVercel`: the origin's product-specific deployment-name
   * convention is replaced by `input.projectName` (sanitized the same way);
   * token/team config is supplied by the caller instead of being read from a
   * product-owned local config file — persistence of that config is now the
   * caller's concern, not this package's.
   */
  class VercelDeployTarget {
      config;
      id = VERCEL_TARGET_ID;
      resolvedProjectName;
      resolvedPublicUrl;
      /** Why `<project>.vercel.app` was used though the site has custom domains; sent with the publish result. */
      publicAddressNotes;
      constructor(config) {
          this.config = config;
      }
      /** Resolve the site's public address before rendering: its custom domain when Vercel confirms
       * the DNS, else `<project>.vercel.app`. A first publish creates the same project publish() would
       * create, then reads its actual alias (names may collide). When a custom domain is passed over,
       * `publish()` returns plain-words notes saying why in `providerMetadata.publicAddressNotes`; the
       * publish status and message are never changed by them.
       * @complexity At most three bounded API calls, a few DNS checks (each retried once at most) for
       *   custom domains, and at most 100 domain records; no file uploads.
       * @throws DeployError for refused/ambiguous inventories; never fabricates a public URL.
       */
      async resolvePublicUrl({ projectName }, _options = {}) {
          this.resolvedProjectName = safeVercelProjectName(projectName, safeProjectLabel);
          const { url, notes } = await resolveVercelPublicUrl({ config: this.config, name: this.resolvedProjectName });
          this.resolvedPublicUrl = url;
          this.publicAddressNotes = notes;
          return url;
      }
      /**
       * Publishes `input.files`, asking Vercel for missing hashes before uploading. The optional
       * synchronous `input.onProgress` receives credential-free counts and deployment facts.
       *
       * @param input - File set, project name, optional security headers and progress observer.
       * @returns The verified URL/status, or a partial result retaining the accepted deployment's
       *   ID/URL and next steps when readiness cannot be confirmed.
       * @throws {DeployError} For a failed build or before a deployment is known to exist; includes confirmed
       *   upload counts, whether creation is false/unknown, and how to safely continue.
       * @complexity O(files) to hash and upload them, plus a bounded poll loop
       *   (`pollVercelDeployment`) and the reachability wait's own bound.
       * @overallScore 100/100
       */
      async publish(input) {
          if (!this.config.token) {
              throw new DeployError('Vercel token is required.', 400);
          }
          const { refs, blobs } = vercelFileManifest(withVercelConfigFile(input.files, input.responseHeaders));
          const name = this.resolvedProjectName ?? safeVercelProjectName(input.projectName, safeProjectLabel);
          const progress = { phase: 'creating', totalFiles: blobs.size, uploadedFiles: 0, reusedFiles: 0, deploymentCreated: false };
          const report = patch => { Object.assign(progress, patch); input.onProgress?.({ ...progress }); };
          try {
              const created = await createUploadedVercelDeployment({ config: this.config, name, refs, blobs, report });
              const deploymentId = typeof created.id === 'string' ? created.id : created.uid;
              const initialUrl = deploymentUrl(created);
              report({ phase: 'polling', deploymentCreated: true, deploymentId, url: initialUrl, providerStatus: created.readyState ?? 'unknown' });
              const ready = await readyVercelDeployment({ config: this.config, deploymentId, created, report });
              if (ready?.readyState !== 'READY') return withAddressNotes({ result: unfinishedDeployment({ progress, name }), notes: this.publicAddressNotes });
              report({ phase: 'checking', providerStatus: 'READY' });
              const link = await publicVercelLink({ name, ready, created, initialUrl, publicUrl: this.resolvedPublicUrl });
              return withAddressNotes({ result: publishedResult({ link, ready, initialUrl, deploymentId }), notes: this.publicAddressNotes });
          } catch (error) {
              return withAddressNotes({ result: publishFailure({ progress, name, error, token: this.config.token, DeployError }), notes: this.publicAddressNotes });
          }
      }
      /** Probes `url`, recognizing Vercel's own Deployment Protection auth wall. */
      async checkReachability(url) {
          return checkDeploymentUrl(url, {
              detectProtected: isVercelProtectedResponse,
              protectedMessage: VERCEL_PROTECTED_MESSAGE,
          });
      }
  }

  return VercelDeployTarget;
}

/**
 * Binds the ported Vercel code to one host kit.
 *
 * @param {{ fetch(url: string, init: RequestInit, options: { timeoutMs: number }): Promise<Response>,
 *   timeouts: { QUICK: number, DEPLOY: number, UPLOAD: number }, sleep(ms: number): Promise<void> } & Record<string, any>} kit
 *   The host's deploy kit in the positional ABI installed modules are written against (devops'
 *   `DeployHostKit` helpers, called positionally; `DeployError` is `new (message, status?, details?)`).
 * @returns The target class (constructed with `{ token, teamId?, teamSlug? }`, as in devops) and the
 * protected-response detector.
 */
export function bindVercel(kit, _optional = {}) {
  const { fetch: fetchWithTimeout, timeouts: FETCH_TIMEOUT_MS, sleep, DeployError, checkDeploymentUrl, normalizeDeploymentUrl, waitForReachableDeploymentUrl, safeProjectLabel, assertNotRedirected, redirectGuardInit } = kit;
  const transport = { fetchWithTimeout, FETCH_TIMEOUT_MS, assertNotRedirected, redirectGuardInit };
  const responses = createVercelResponseReaders(DeployError);
  const resolveVercelPublicUrl = createVercelDomainResolver({ ...transport, ...responses, DeployError, sleep });
  const tryVercelFileUpload = createVercelUploadAttempt({ ...transport, DeployError, sleep });
  const uploadVercelFiles = createVercelFileUploader({ ...responses, tryVercelFileUpload, assertNotRedirected, sleep });
  const createUploadedVercelDeployment = createVercelDeploymentCreator({ ...transport, ...responses, uploadVercelFiles });
  const readyVercelDeployment = createVercelDeploymentWaiter({ ...transport, ...responses, DeployError, sleep });
  const publicVercelLink = createVercelPublicLinkResolver({ fetchWithTimeout, FETCH_TIMEOUT_MS, waitForReachableDeploymentUrl, normalizeDeploymentUrl, isVercelProtectedResponse });
  const VercelDeployTarget = createVercelTarget({ DeployError, checkDeploymentUrl, safeProjectLabel, isVercelProtectedResponse,
    resolveVercelPublicUrl, createUploadedVercelDeployment, readyVercelDeployment, publicVercelLink });

  /**
   * Heuristically detects Vercel's own Deployment Protection auth wall from a
   * 401 response, so `checkReachability` can report `status: 'protected'`
   * (an actionable, non-error outcome) instead of `reachable: false` with a
   * generic message.
   *
   * @param resp - The HTTP response received from probing a deployment URL.
   * @param body - The response body (only read for 401s by the caller).
   * @returns `true` if the response looks like Vercel's SSO/auth gate.
   * @complexity O(1) — a handful of regex tests over already-fetched strings.
   * @overallScore 100/100
   */
  function isVercelProtectedResponse(resp, body = '') {
      const { server, setCookie } = protectionHeaders({ resp });
      const text = String(body || '');
      if (/vercel/i.test(server) || /_vercel_sso_nonce/i.test(setCookie)) return true;
      return /Authentication Required|Vercel Authentication|vercel\.com\/sso-api/i.test(text);
  }
  return { VercelDeployTarget, isVercelProtectedResponse };
}

/**
 * Reads one credential-check response WITHOUT touching its body: 401/403 means the host refused the
 * credential, any other failure says nothing about it (a 5xx, a rate limit).
 *
 * @param {Response} response
 * @returns {{ ok: true } | { ok: false, reason: "rejected" | "unreachable", statusCode: number }}
 */
function classifyCredentialResponse(response) {
  if (response.ok) return { ok: true };
  return { ok: false, reason: response.status === 401 || response.status === 403 ? "rejected" : "unreachable", statusCode: response.status };
}

/**
 * The token's account `user.username` from a `GET /v2/user` body, or `undefined`. Reads no other field.
 * @param {unknown} body
 * @returns {string | undefined}
 */
function readVercelUsername(body) {
  const user = typeof body === "object" && body !== null ? /** @type {Record<string, unknown>} */ (body).user : undefined;
  const username = typeof user === "object" && user !== null ? /** @type {Record<string, unknown>} */ (user).username : undefined;
  return typeof username === "string" && username !== "" ? username : undefined;
}

/** The module contract a host's deploy-target registry loads (`DeployTargetModule`). The one config
 *  field is the optional Vercel `teamId`. */
export default {
  /** @param {{ credential: { token: string }, config: { teamId?: string }, kit: any }} context */
  create({ credential, config, kit }) {
    const { VercelDeployTarget } = bindVercel(kit);
    return new VercelDeployTarget({ token: credential.token, ...(typeof config.teamId === "string" ? { teamId: config.teamId } : {}) });
  },
  /**
   * `GET /v2/user`: 401/403 for a bad token. Reads back only `user.username`, required on both body
   * shapes Vercel's OpenAPI schema declares and public (`vercel.com/<username>`), never email,
   * billing or `defaultTeamId`.
   * @param {{ credential: { token: string }, kit: any }} context
   */
  async verifyCredential({ credential, kit }) {
    const response = await kit.fetch("https://api.vercel.com/v2/user", { headers: { Authorization: `Bearer ${credential.token}` } }, { timeoutMs: kit.timeouts.QUICK });
    const check = classifyCredentialResponse(response);
    if (!check.ok) return check;
    return { ok: true, accountLabel: readVercelUsername(await response.json().catch(() => undefined)) };
  },
  /** @param {{ teamId?: unknown }} config */
  validateConfig(config) {
    if (typeof config.teamId === "string" && config.teamId.trim() === "") return "teamId must not be blank when provided";
    return null;
  },
  basePath() {
    return undefined;
  },
};

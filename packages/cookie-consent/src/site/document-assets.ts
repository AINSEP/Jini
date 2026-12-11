import type { ConsentConfig, DeclaredScript, RawContribution } from '@jini-ai/core/contracts/site/cookie-consent';
import { renderBanner, renderScriptAssets } from '../render/index.js';
import { siteBannerMode, toSiteCookieConsent } from './cookie-consent.js';
import { heldScriptMarkup, prepareConsentHtml } from './managed-html.js';
import { resolveTrackerSource, type SiteConsentPolicy, type TrackerFinding, type TrackerHostPolicy } from './host-policy.js';
import { validateScripts } from '../contracts/scripts.js';
import type { ConsentAssetInput, ConsentDocumentAssets } from './runtime-ports.js';
export type { ConsentAssetInput, ConsentDocumentAssets } from './runtime-ports.js';

/** Document construction consumes data, never a completed response body. */
export async function siteConsentDocumentAssets(required: ConsentAssetInput & {
  readPolicy: () => Promise<SiteConsentPolicy | null>;
  readDeclarations: () => Promise<readonly DeclaredScript[]>;
  hasConsent: boolean;
  preview: () => boolean;
  exporting: () => boolean;
  plugins: (required: { live: boolean }) => Promise<readonly RawContribution[]>;
  clientSrc: string | undefined;
  extensionSrc: string;
  loaderSrc: string;
  endpoint: string;
}, _optional = {}): Promise<ConsentDocumentAssets> {
  const config = await required.readPolicy();
  const trackerPolicy = config?.trackerPolicy;
  const authored: TrackerFinding[] = [];
  const prepared = required.html === undefined ? undefined : prepareConsentHtml({ html: required.html, trackerPolicy }, { onHeldAuthoredTracker: finding => authored.push(finding) });
  const preview = required.preview();
  const off = Boolean(config && siteBannerMode({ config }) === 'off');
  const metadata = prepared ? { html: prepared.html } : {};
  const staticAssets = staticLoaderAssets({ required, config, preview, off });
  if (staticAssets) return { ...metadata, ...staticAssets };
  const delivery = declaredDelivery({ input: [...required.scripts, ...await required.readDeclarations()], trackerPolicy });
  const rendered = await renderDocumentAssets({ required, config, preview, off, delivery });
  return { ...metadata, ...rendered, ...(off && pausedTracking({ authored, delivery })) };
}

function staticLoaderAssets({ required, config, preview, off }: {
  required: Parameters<typeof siteConsentDocumentAssets>[0]; config: SiteConsentPolicy | null; preview: boolean; off: boolean;
}): ConsentDocumentAssets | undefined {
  if (!required.static) return undefined;
  if (!config || preview || !required.hasConsent) return { head: '', body: '' };
  return off ? undefined : { head: `<script src="${required.loaderSrc}" defer data-jini-consent-loader></script>`, body: '' };
}

function pausedTracking({ authored, delivery }: {
  authored: readonly TrackerFinding[]; delivery: ReturnType<typeof declaredDelivery>;
}): Pick<ConsentDocumentAssets, 'pausedTrackers'> {
  const paused = [...authored, ...delivery.trackers.map(({ tracker }) => tracker)].filter(tracker => tracker.decision === 'ask');
  const pausedTrackers = [...new Map(paused.map(tracker => [tracker.host, tracker])).values()];
  return pausedTrackers.length ? { pausedTrackers } : {};
}

/** Static documents share managed shells' cached publication; off-mode declarations need no consent runtime.
 * @complexity O(declared scripts) time/space when off; reuses the cached declaration Promise without I/O.
 * Tracker declarations stay out of the off-mode delivery path even without a client. */
async function renderDocumentAssets({ config, required, preview, off, delivery }: {
  config: ConsentConfig | null; required: Parameters<typeof siteConsentDocumentAssets>[0];
  preview: boolean; off: boolean; delivery: ReturnType<typeof declaredDelivery>;
}): Promise<{ head: string; body: string }> {
  const { scripts, trackers } = delivery;
  if (preview || !config || !required.hasConsent) return { head: renderScriptAssets({ scripts: scripts.filter(script => script.consent === undefined) }), body: '' };
  if (off) return { head: renderScriptAssets({ scripts }), body: '' };
  const rendered = await renderDocumentConsent({ required, config, scripts });
  const held = trackers.map(({ script, tracker }) => heldScriptMarkup({
    script: renderScriptAssets({ scripts: [script] }), categories: [...new Set([...script.consent ?? [], tracker.category])],
  })).join('');
  return { ...rendered, head: held + rendered.head };
}

/** A declaration cannot turn a known tracker into a necessary asset or an opt-out region default. */
function declaredDelivery({ input, trackerPolicy }: { input: readonly DeclaredScript[]; trackerPolicy?: TrackerHostPolicy | undefined }) {
  const scripts: DeclaredScript[] = [];
  const trackers: { script: DeclaredScript; tracker: TrackerFinding }[] = [];
  for (const script of validateScripts({ scripts: input }).scripts) {
    const tracker = resolveTrackerSource({ src: script.src, trackerPolicy });
    if (tracker?.decision === 'remove') continue;
    if (tracker?.decision === 'ask') trackers.push({ script, tracker });
    else scripts.push(script);
  }
  return { scripts, trackers };
}

/** Render the shared banner and client assets once a usable snapshot has been selected. */
async function renderDocumentConsent({ required, config, scripts }: {
  required: Parameters<typeof siteConsentDocumentAssets>[0]; config: ConsentConfig; scripts: readonly DeclaredScript[];
}): Promise<{ head: string; body: string }> {
  const live = !required.exporting();
  const plugins = await required.plugins({ live });
  const { banner, options } = toSiteCookieConsent({ config, policy: config.policyVersion }, { plugins });
  const rendered = renderBanner({ ...banner, client: { ...banner.client, scripts, ...(live ? { context: `${required.endpoint}/context` } : {}) } }, {
    ...options, ...(required.clientSrc === undefined ? {} : { clientSrc: required.clientSrc }), extensionSrc: required.extensionSrc,
    evidence: live ? { mode: 'durable', endpoint: required.endpoint } : { mode: 'local' },
  });
  return { head: rendered.head, body: rendered.body + '<a class="jini-consent-settings" href="#privacy-choices" data-consent-open>Cookie settings</a>' };
}

/** JSON declaration URLs are invisible to an HTML crawler. No live collectors enter an export. */
export async function siteConsentExportAssets({ readPolicy, readDeclarations, hasConsent, client, extensionSrc }: {
  readPolicy: () => Promise<ConsentConfig | null>;
  readDeclarations: () => Promise<readonly DeclaredScript[]>;
  hasConsent: () => boolean;
  client: () => { src: string } | undefined;
  extensionSrc: string;
}, _optional = {}): Promise<readonly string[]> {
  const config = await readPolicy();
  const declared = await readDeclarations();
  const local = declared.filter(script => script.src.startsWith('/') && (config || script.consent === undefined)).map(script => script.src);
  if (!config || siteBannerMode({ config }) === 'off') return local;
  if (!hasConsent()) throw new Error('cookie consent export has no consent configuration');
  const loadedClient = client();
  return [...(loadedClient ? [loadedClient.src] : []), extensionSrc, ...local];
}

export function staticConsentLoaderScript({ head, body, exporting }: { head: string; body: string; exporting: boolean }, _optional = {}): string {
  return `(()=>{
      if(document.getElementById('jini-consent-config'))return;
      const template=document.createElement('template');template.innerHTML=${JSON.stringify(head + body)};
      ${exporting ? String.raw`// Only this server-owned contribution is rebased, never the authored document.
      const base=document.currentScript?new URL('..',document.currentScript.src).pathname.replace(/\/$/,''):'';
      const prefix=value=>typeof value==='string'&&/^\/(?!\/)/.test(value)?base+value:value;
      for(const node of template.content.querySelectorAll('[src],[href]')){
        for(const attr of ['src','href'])if(node.hasAttribute(attr))node.setAttribute(attr,prefix(node.getAttribute(attr)));}
      const config=template.content.querySelector('#jini-consent-config');
      if(config)config.textContent=JSON.stringify(JSON.parse(config.textContent),(key,value)=>key==='src'?prefix(value):value);` : ''}
      const scripts=[];
      for(const node of [...template.content.childNodes]){
        if(node.nodeName==='SCRIPT'&&node.getAttribute('src'))scripts.push(node);
        else document.body.append(node);
      }
      for(const node of scripts){const script=document.createElement('script');
        for(const attr of node.attributes)script.setAttribute(attr.name,attr.value);
        script.async=false;document.body.append(script);}
    })();`;
}

export async function documentPlugins(required: {
  live: boolean;
  adapters: () => readonly RawContribution[];
  browserPlugins: () => Promise<readonly RawContribution[]>;
  diagnosticsEnabled: () => Promise<boolean>;
  diagnostics: () => RawContribution;
}, _optional = {}): Promise<readonly RawContribution[]> {
  if (!required.live) return [];
  return [...required.adapters(), ...await required.browserPlugins(), ...(await required.diagnosticsEnabled() ? [required.diagnostics()] : [])];
}

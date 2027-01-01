import { escapeHtml } from '@jini-ai/core/text';
import { declaredScriptDelivery } from './scripts.js';
/** @file Pure strings: no DOM, no Node. The same output feeds live pages, the static export and the admin
 * preview iframe, so preview and live cannot drift. The markup is identical for every visitor: region and GPC
 * variants are toggled by CSS from <html> attributes the client sets, so pages stay cacheable. */
import { BANNER_MODES, CONFIG_ID, type BannerMode, type Category, type ClientConfig, type Evidence, type RegionMode } from '../contract.js';
import { CONSENT_PLACEMENTS } from '../contracts/placements.js';
import { BASE_CSS } from './base-css.js';
import { resolveTracker, type HostChoices, type TrackerOptions } from '../contracts/trackers.js';
import { compileConsentCss, type ConsentAppearanceTokens, type ConsentCssProblem } from './css.js';

export type ConsentPlacement = typeof CONSENT_PLACEMENTS[number];

/** Every visible string is owner copy; DEFAULT_COPY fills only what the host leaves out. */
export interface BannerCopy {
  title: string; message: string; acceptLabel: string; rejectLabel: string; preferencesLabel: string;
  saveLabel: string; doNotSellLabel: string; categoriesLegend: string; gpcNote: string; errorMessage: string;
  reopenLabel: string; privacyLabel: string; privacyPolicyUrl: string;
  secondaryLinkLabel?: string; secondaryLinkUrl?: string;
  categoryLabels: Record<Category, string>;
}
export const DEFAULT_COPY: Readonly<BannerCopy> = Object.freeze({
  title: 'Cookies', message: 'We use optional cookies for analytics and marketing only if you agree.',
  acceptLabel: 'Accept', rejectLabel: 'Reject', preferencesLabel: 'Preferences', saveLabel: 'Save preferences',
  doNotSellLabel: 'Do not sell or share my personal information', categoriesLegend: 'Cookie categories',
  gpcNote: 'Your browser privacy signal is on, so analytics and marketing stay off.',
  errorMessage: 'Your choice could not be saved yet. Optional cookies stay off until it is.',
  reopenLabel: 'Privacy choices', privacyLabel: 'Privacy policy', privacyPolicyUrl: '',
  categoryLabels: { necessary: 'Necessary (always on)', functional: 'Functional', analytics: 'Analytics', marketing: 'Marketing' },
});

export type BannerCopyInput = Partial<Omit<BannerCopy, 'categoryLabels'>> & { categoryLabels?: Partial<Record<Category, string>> };
export interface RenderBannerConfig { mode: BannerMode; client: Omit<ClientConfig, 'banner'>; copy: BannerCopyInput }
export interface RenderBannerOptions {
  evidence?: Evidence; placement?: ConsentPlacement; reopen?: 'corner' | 'link';
  appearance?: ConsentAppearanceTokens; customCss?: string;
  /** URL of dist/client.min.js as the host serves it. Omitted in a preview. */
  clientSrc?: string; extensionSrc?: string; nonce?: string;
  /** Scriptless admin preview: the banner renders open for the given region; htmlAttrs go on the iframe's <html>. */
  preview?: { region: RegionMode; panel?: boolean };
  /** Owner decisions for known tracker hosts; used while rendering, never sent to the page. */
  trackers?: TrackerOptions["trackers"];
  hostChoices?: HostChoices | undefined;
}
export interface RenderedBanner { head: string; body: string; htmlAttrs: string; problems: ConsentCssProblem[] }

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const EMPTY: RenderedBanner = Object.freeze({ head: '', body: '', htmlAttrs: '', problems: [] }) as RenderedBanner;

// MOVED-FROM: @jini-ai/cms consent/html/render.ts consentPolicyHref. Follow-up (P4): delete the cms copy.
/** Refuse executable/data/protocol-relative links; local pages are the common case. @complexity O(url length). */
export function safeHref({ url }: { url: string | undefined }, _optional: Record<string, never> = {}): string | null {
  if (!url) return null;
  if (/^\/(?!\/)/.test(url) && !/[\\\x00-\x20]/.test(url)) return url;
  try { const parsed = new URL(url); return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null; }
  catch { return null; }
}

/** Owner copy over the defaults; a non-string field falls back instead of rendering "undefined". */
export function resolveCopy(input: BannerCopyInput = {}, _optional: Record<string, never> = {}): BannerCopy {
  const pick = <T extends object>(base: T, over: object | undefined): T =>
    Object.fromEntries(Object.entries(base).map(([k, v]) => [k, typeof (over as Record<string, unknown> | undefined)?.[k] === 'string' ? (over as Record<string, string>)[k] : v])) as T;
  const { categoryLabels, ...rest } = DEFAULT_COPY;
  const merged = pick(rest, input) as BannerCopy;
  if (!merged.rejectLabel.trim()) merged.rejectLabel = DEFAULT_COPY.rejectLabel;
  for (const key of ['secondaryLinkLabel', 'secondaryLinkUrl'] as const) if (typeof input[key] === 'string') merged[key] = input[key];
  merged.categoryLabels = pick(categoryLabels, input.categoryLabels);
  return merged;
}

/** @example renderBanner({ mode: 'jini', client: { contract: 1, policy: '2026-10-26', regionMode: 'auto' }, copy: {} }, { clientSrc: '/consent/client.min.js', evidence: { mode: 'local' } })
 * @complexity O(copy + CSS length). */
export function renderBanner({ mode, client, copy }: RenderBannerConfig, options: RenderBannerOptions = {}): RenderedBanner {
  if (!BANNER_MODES.includes(mode)) return EMPTY;
  const evidence = options.evidence ?? { mode: 'local' };
  const delivery = clientAssets({ client, preview: Boolean(options.preview), choices: options.hostChoices, trackers: options.trackers });
  const n = options.nonce ? ` nonce="${escapeHtml({ text: String(options.nonce) })}"` : '';
  const head = delivery.head + `<script type="application/json" id="${CONFIG_ID}">${json({ ...delivery.client, banner: mode, evidence })}</script>${clientScript(options, n)}`;
  const htmlAttrs = previewAttrs(options.preview);
  if (mode !== 'jini') return { head, body: '', htmlAttrs, problems: [] };
  const compiled = compileConsentCss({ css: options.customCss ?? '', tokens: options.appearance ?? {} });
  const style = `<style data-jini-consent-style${n}>${BASE_CSS}${compiled.css}</style>`;
  return { head: style + head, body: markup({ copy: resolveCopy(copy), options, evidence }), htmlAttrs, problems: compiled.problems };
}

/** A preview is scriptless: the admin iframe shows the markup, never runs the client. */
function clientScript({ preview, clientSrc, extensionSrc }: RenderBannerOptions, nonceAttr: string): string {
  if (preview || !clientSrc) return '';
  const core = `<script src="${escapeHtml({ text: String(clientSrc) })}" defer${nonceAttr}></script>`;
  return core + (extensionSrc ? `<script src="${escapeHtml({ text: String(extensionSrc) })}" defer${nonceAttr}></script>` : '');
}

/** Attributes for the preview iframe's <html>, standing in for what the client sets on a live page. */
function previewAttrs(preview: RenderBannerOptions['preview']): string {
  if (!preview) return '';
  return `data-consent="pending" data-consent-region="${preview.region === 'opt-out' ? 'opt-out' : 'opt-in'}" data-consent-open`;
}

function links(copy: BannerCopy): string {
  const privacy = safeHref({ url: copy.privacyPolicyUrl });
  const second = safeHref({ url: copy.secondaryLinkUrl });
  const items = [privacy ? `<a href="${escapeHtml({ text: String(privacy) })}">${escapeHtml({ text: String(copy.privacyLabel) })}</a>` : '',
    second && copy.secondaryLinkLabel ? `<a href="${escapeHtml({ text: String(second) })}">${escapeHtml({ text: String(copy.secondaryLinkLabel) })}</a>` : ''].filter(Boolean);
  return items.length ? `<p class="jini-consent-links">${items.join(' · ')}</p>` : '';
}

function categories(copy: BannerCopy): string {
  const box = (name: Category, attrs: string) => `<label><input type="checkbox" name="${name}"${attrs}>${escapeHtml({ text: String(copy.categoryLabels[name]) })}</label>`;
  return box('necessary', ' checked disabled') + box('functional', '') + box('analytics', '') + box('marketing', '');
}

function markup({ copy, options, evidence }: { copy: BannerCopy; options: RenderBannerOptions; evidence: Evidence }): string {
  const b = (action: string, label: string, extra = '') => `<button type="button" data-consent-action="${action}"${extra}>${escapeHtml({ text: String(label) })}</button>`;
  const placement = CONSENT_PLACEMENTS.includes(options.placement!) ? options.placement! : 'bottom-bar';
  const reopen = options.reopen === 'link' ? '' : `<button type="button" class="jini-consent-reopen" data-consent-open>${escapeHtml({ text: String(copy.reopenLabel) })}</button>`;
  return `<section id="jini-consent" class="jini-consent" role="dialog" aria-modal="false" aria-labelledby="jini-consent-title" data-placement="${placement}" data-evidence="${evidence.mode}"${options.preview ? ' data-preview' : ' hidden'}>
<h2 id="jini-consent-title">${escapeHtml({ text: String(copy.title) })}</h2><p>${escapeHtml({ text: String(copy.message) })}</p>${links(copy)}
<p data-consent-gpc>${escapeHtml({ text: String(copy.gpcNote) })}</p><p role="alert" data-consent-error hidden>${escapeHtml({ text: String(copy.errorMessage) })}</p>
<div class="jini-consent-actions">${b('reject', copy.rejectLabel)}${b('accept', copy.acceptLabel)}</div>
${b('do-not-sell', copy.doNotSellLabel, ' class="jini-consent-link" data-consent-only="opt-out"')}
<details${options.preview?.panel ? ' open' : ''}><summary>${escapeHtml({ text: String(copy.preferencesLabel) })}</summary><fieldset><legend>${escapeHtml({ text: String(copy.categoriesLegend) })}</legend>${categories(copy)}</fieldset>
<div class="jini-consent-actions">${b('save', copy.saveLabel)}${b('reject', copy.rejectLabel)}</div></details>
</section>${options.preview ? '' : reopen}`;
}

function clientAssets({ client, preview, ...options }: { client: RenderBannerConfig['client']; preview: boolean; } & TrackerOptions) {
  const delivery = declaredScriptDelivery({ scripts: client.scripts ?? [] }, options);
  const trackerSources = delivery.scripts.filter(script => {
    const item = resolveTracker(script, options);
    return item?.listed || item?.explicit;
  }).map(script => script.src);
  const extra = trackerSources.length ? { trackerSources } : {};
  return { head: preview ? '' : delivery.head, client: client.scripts ? { ...client, scripts: delivery.scripts, ...extra } : client };
}

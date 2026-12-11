import type { Optional } from '../contract.js';

export interface KnownTracker {
  readonly host: string;
  readonly vendor: string;
  readonly category: Optional;
}

/** Dedicated tracker hosts only. Shared image, search and CDN hosts need more evidence than a hostname. */
export const KNOWN_TRACKERS: readonly KnownTracker[] = [
  { host: 'google-analytics.com', vendor: 'Google Analytics', category: 'analytics' },
  { host: 'googletagmanager.com', vendor: 'Google Tag Manager', category: 'marketing' },
  { host: 'doubleclick.net', vendor: 'Google Ads', category: 'marketing' },
  { host: 'googleadservices.com', vendor: 'Google Ads', category: 'marketing' },
  { host: 'connect.facebook.net', vendor: 'Meta Pixel', category: 'marketing' },
  { host: 'analytics.tiktok.com', vendor: 'TikTok Pixel', category: 'marketing' },
  { host: 'snap.licdn.com', vendor: 'LinkedIn Insight', category: 'marketing' },
  { host: 'px.ads.linkedin.com', vendor: 'LinkedIn Insight', category: 'marketing' },
  { host: 'hotjar.com', vendor: 'Hotjar', category: 'analytics' },
  { host: 'hotjar.io', vendor: 'Hotjar', category: 'analytics' },
  { host: 'clarity.ms', vendor: 'Microsoft Clarity', category: 'analytics' },
  { host: 'fullstory.com', vendor: 'FullStory', category: 'analytics' },
  { host: 'cdn.pendo.io', vendor: 'Pendo', category: 'analytics' },
  { host: 'cdn.mouseflow.com', vendor: 'Mouseflow', category: 'analytics' },
  { host: 'cdn.luckyorange.com', vendor: 'Lucky Orange', category: 'analytics' },
  { host: 'cdn.luckyorange.net', vendor: 'Lucky Orange', category: 'analytics' },
  { host: 'cdn.logrocket.io', vendor: 'LogRocket', category: 'analytics' },
  { host: 'cdn.lr-ingest.com', vendor: 'LogRocket', category: 'analytics' },
  { host: 'cdn.smartlook.com', vendor: 'Smartlook', category: 'analytics' },
  { host: 'cdn.inspectlet.com', vendor: 'Inspectlet', category: 'analytics' },
  { host: 'cdn.contentsquare.net', vendor: 'Contentsquare', category: 'analytics' },
  { host: 'cdn.heapanalytics.com', vendor: 'Heap', category: 'analytics' },
  { host: 'cdn.segment.com', vendor: 'Segment', category: 'analytics' },
  { host: 'widget.intercom.io', vendor: 'Intercom', category: 'functional' },
  { host: 'embed.tawk.to', vendor: 'Tawk.to', category: 'functional' },
  { host: 'client.crisp.chat', vendor: 'Crisp', category: 'functional' },
  { host: 'bat.bing.com', vendor: 'Microsoft Advertising', category: 'marketing' },
];

const trackerByHost = new Map(KNOWN_TRACKERS.map(tracker => [tracker.host, tracker]));
const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DNS_HOST = new RegExp(`^${DNS_LABEL}(?:\\.${DNS_LABEL})+$`);

/** Normalize a bare DNS name, including a final DNS root dot. Policy keys never contain paths or ports. */
export function normalizeConsentHost({ host }: { host: string }, _optional = {}): string | undefined {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  return normalized.length <= 253 && DNS_HOST.test(normalized) ? normalized : undefined;
}

/** Match the nearest curated hostname at a DNS label boundary. */
export function matchKnownTracker({ host }: { host: string }, _optional = {}): KnownTracker | undefined {
  let candidate = normalizeConsentHost({ host });
  while (candidate) {
    const tracker = trackerByHost.get(candidate);
    if (tracker) return tracker;
    const dot = candidate.indexOf('.');
    candidate = dot < 0 ? undefined : candidate.slice(dot + 1);
  }
  return undefined;
}

/** Local asset paths have no external host. Resolve network-path URLs with the same HTTPS default. */
export function consentSourceHost({ src }: { src: string }, _optional = {}): string | undefined {
  try {
    const url = new URL(src, 'https://consent.invalid');
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname === 'consent.invalid') return undefined;
    return normalizeConsentHost({ host: url.hostname });
  } catch {
    return undefined;
  }
}

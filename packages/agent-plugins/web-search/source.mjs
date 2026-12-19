import { domainToASCII } from 'node:url';

const publicDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const reserved = ['localhost', 'local', 'internal', 'home.arpa', 'onion', 'test', 'invalid', 'example'];
const aggregators = [
  'indeed.com', 'glassdoor.com', 'linkedin.com', 'ziprecruiter.com', 'simplyhired.com',
  'jooble.org', 'careerjet.com', 'jobrapido.com', 'talent.com', 'pricegrabber.com',
  'pricerunner.com', 'idealo.com', 'shopzilla.com', 'slickdeals.net', 'price.com',
];
const trackingParameter = /^(?:utm_[a-z_]+|gclid|dclid|fbclid|msclkid)$/iu;
const expired = /\b(?:this (?:job|listing|posting|offer|deal|coupon|sale) (?:has expired|has ended|is closed|is no longer available)|(?:applications|the application period) (?:have|has) closed)\b/iu;

function matches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function normalizeDomain(value) {
  if (/[\s/:@?#\\[\]*%]/u.test(value)) return undefined;
  const host = domainToASCII(value).replace(/\.$/u, '');
  if (host.length <= 253 && publicDomain.test(host) && !reserved.some(suffix => matches(host, suffix))) return host;
}

export function domainFilters(allow = [], deny = []) {
  const parse = names => names.map(name => {
    const host = normalizeDomain(name);
    if (!host) throw new Error('Use public domain names without ports or wildcards.');
    return host;
  });
  return { allow: parse(allow), deny: parse(deny) };
}

function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
  return url;
}

function allowHost(host, { allow, deny }) {
  return !deny.some(domain => matches(host, domain)) && (!allow.length || allow.some(domain => matches(host, domain)));
}

export function describeSource(value, snippet, observedAt, filters) {
  const url = publicUrl(value);
  if (!url) return undefined;
  const host = normalizeDomain(url.hostname);
  if (!host || !allowHost(host, filters)) return undefined;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (trackingParameter.test(key)) url.searchParams.delete(key);
  }
  if (url.href.length > 2048) return undefined;
  return {
    canonicalUrl: url.href, observedAt,
    sourceKind: aggregators.some(domain => matches(host, domain)) ? 'aggregator' : 'unclassified',
    expiryStatus: expired.test(snippet) ? 'expired-in-snippet' : 'unknown',
  };
}

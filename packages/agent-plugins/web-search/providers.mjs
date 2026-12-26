const publicEndpoint = 'https://html.duckduckgo.com/html/';
const tokenEndpoint = 'https://api.search.brave.com/res/v1/web/search';

export class SearchHumanCheckError extends Error {
  name = 'SearchHumanCheckError';
  code = 'SEARCH_HUMAN_CHECK';
  constructor() {
    super('The search engine asked for a human check. Open the search in a browser, or use a search provider with an API key.');
  }
}

// Markup of the challenge page itself. Result text is escaped, so a result cannot contain these tags.
const humanCheckMarkup = /<[^<>]*(?:id=["']challenge-form["']|class=["'][^"']*anomaly-modal|action=["'][^"']*\/anomaly\.js)/iu;

async function requireAnswer(response, humanCheckStatus) {
  if (response.status === humanCheckStatus) {
    await response.body?.cancel();
    throw new SearchHumanCheckError();
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Search provider returned HTTP ${response.status}.`);
  }
}

async function responseText(http, url, headers, signal, { humanCheckStatus } = {}) {
  const timeout = AbortSignal.timeout(8000);
  const response = await http.fetch({ url: url.href }, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  await requireAnswer(response, humanCheckStatus);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      // The HTML endpoint can return large challenge pages.
      if (size > 1_000_000) throw new Error('Search provider returned too much data.');
      chunks.push(value);
    }
  } finally {
    // Cleanup must preserve the read outcome even if the provider fails to cancel.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

const entities = new Map(Object.entries({ amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"',
  hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·' }));

function decode(value) {
  return value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*);/giu, (raw, name) => {
    if (!name.startsWith('#')) return entities.get(name.toLowerCase()) ?? raw;
    const hexadecimal = name[1].toLowerCase() === 'x';
    const code = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
    return String.fromCodePoint(code);
  });
}

export function plainText(value, limit) {
  if (typeof value !== 'string') return '';
  return decode(value.replace(/<[^>]*>/gu, '')).replace(/[\s\x00-\x1f\x7f]+/gu, ' ').trim().slice(0, limit).trimEnd();
}

function destination(raw) {
  if (!raw) return undefined;
  const href = decode(raw);
  const url = URL.parse(href, publicEndpoint);
  if (!url) return undefined;
  if (['duckduckgo.com', 'html.duckduckgo.com'].includes(url.hostname)) {
    if (url.pathname === '/l/') return url.searchParams.get('uddg');
    if (url.pathname === '/y.js') return undefined;
  }
  return /^(?:https?:)?\/\//iu.test(href) ? url.href : undefined;
}

function linkCandidate(attributes, text) {
  const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(attributes);
  return { title: text, url: destination(href?.[1] ?? href?.[2]), snippet: '' };
}

function requireEmptyResultsPage(html) {
  if (humanCheckMarkup.test(html)) throw new SearchHumanCheckError();
  if (!/class=["'][^"']*\bno-results\b/iu.test(html)) {
    throw new Error('Search provider returned an unrecognized results page.');
  }
}

function htmlCandidates(html) {
  const candidates = [];
  for (const [, attributes, text] of html.matchAll(/<a\b([^<>]{0,8192})>((?:[^<]|<(?!\/?a\b)){0,8192})<\/a\s*>/giu)) {
    const classes = /\sclass\s*=\s*["']([^"']*)["']/iu.exec(attributes)?.[1]?.split(/\s+/u) ?? [];
    if (classes.includes('result__a')) {
      candidates.push(linkCandidate(attributes, text));
    } else if (candidates.length && classes.includes('result__snippet')) {
      candidates.at(-1).snippet = text;
    }
  }
  if (!candidates.length) requireEmptyResultsPage(html);
  return candidates;
}

export async function publicSearch({ http, query, signal }) {
  const url = new URL(publicEndpoint);
  url.searchParams.set('q', query);
  return htmlCandidates(await responseText(http, url, { Accept: 'text/html' }, signal, { humanCheckStatus: 202 }));
}

export async function tokenSearch({ capabilities, query, count, connectionRef, signal }) {
  if (!connectionRef) throw new Error('Provide a search provider connection reference.');
  const key = await capabilities.connections.getAccessToken({ connectionRef });
  if (!key || !/^[\x21-\x7e]+$/u.test(key)) throw new Error('The search connection lacks a valid API token.');
  const url = new URL(tokenEndpoint);
  url.search = new URLSearchParams({ q: query, count: String(count), result_filter: 'web', text_decorations: 'false' }).toString();
  const data = JSON.parse(await responseText(capabilities.http, url, { Accept: 'application/json', 'X-Subscription-Token': key }, signal));
  if (data?.type !== 'search' || (data.web != null && !Array.isArray(data.web.results))) {
    throw new Error('Search provider returned invalid search data.');
  }
  return (data.web?.results ?? []).map(result => ({ title: result?.title, url: result?.url, snippet: result?.description }));
}

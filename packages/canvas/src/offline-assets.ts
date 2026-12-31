import { ToolInputError } from '@jini-ai/core';

type Mime = 'image/svg+xml' | 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf';
/** Exact authored references resolved by the host for this screen revision. */
export type ScreenAssets = ReadonlyMap<string, { readonly mime: Mime; readonly bytes: Uint8Array }>;

function encode(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

const supported: ReadonlySet<string> = new Set(['image/svg+xml', 'font/woff2', 'font/woff', 'font/ttf', 'font/otf']);

function assetResolver(assets: ScreenAssets, remaining: number) {
  const urls = new Map<string, string>();
  return (key: string, kind?: 'font' | 'image') => {
    const asset = assets.get(key);
    if (!asset || !supported.has(asset.mime) || (kind && !asset.mime.startsWith(kind))) return undefined;
    remaining -= 4 * Math.ceil(asset.bytes.length / 3);
    if (remaining < 0) throw new ToolInputError({ message: 'The offline capture document exceeds the HTML size budget.' });
    const url = urls.get(key) ?? `data:${asset.mime};base64,${encode(asset.bytes)}`;
    urls.set(key, url);
    return url;
  };
}

function inlineCss(css: string, resolve: ReturnType<typeof assetResolver>): string {
  return css.replace(/\b(url|local)\((?:\s*"([^"]*)"|\s*'([^']*)'|([^)]*))\)/giu,
    (token: string, func: string, double?: string, single?: string, bare?: string) => {
      const key = double ?? single ?? bare?.trim() ?? '';
      const data = resolve(key, func.toLowerCase() === 'local' ? 'font' : undefined);
      return data ? `url("${data}")` : token;
    });
}

function inlineImages(root: Element, resolve: ReturnType<typeof assetResolver>): void {
  for (const image of root.querySelectorAll('img,image')) {
    for (const attr of Array.from(image.attributes)) {
      if (attr.localName !== 'src' && attr.localName !== 'href') continue;
      attr.value = resolve(attr.value, 'image') ?? attr.value;
    }
  }
}

/** Parse in a detached, non-browsing document. Missing entries never cause a lookup outside the map. */
export function inlineScreenAssets({ html, assets, document, fragment }: {
  html: string; assets?: ScreenAssets | undefined; document: Document; fragment?: boolean;
}): string {
  if (!assets?.size) return html;
  const doc = document.implementation.createHTMLDocument('');
  const root = fragment ? doc.body : doc.documentElement;
  root.innerHTML = html;
  const resolve = assetResolver(assets, 4_000_000 - html.length);
  inlineImages(root, resolve);
  for (const style of root.querySelectorAll('style')) style.textContent = inlineCss(style.textContent ?? '', resolve);
  for (const node of root.querySelectorAll('[style]')) node.setAttribute('style', inlineCss(node.getAttribute('style')!, resolve));
  return fragment ? root.innerHTML : root.outerHTML;
}

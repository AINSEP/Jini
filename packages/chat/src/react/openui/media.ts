import type { ScreenHost } from '../screens.js';

function playable(url: string) {
  if (url.startsWith('/')) return URL.parse(url, 'https://host.invalid')?.origin === 'https://host.invalid';
  const protocol = URL.parse(url)?.protocol;
  return protocol === 'https:' || protocol === 'blob:';
}

export function mediaSource(url: string, resolve?: ScreenHost['resolveImage']) {
  const protocol = URL.parse(url)?.protocol;
  if (protocol && ['file:', 'javascript:', 'data:'].includes(protocol)) return undefined;
  const source = resolve ? resolve({ url }) : url;
  return source && playable(source) ? source : undefined;
}

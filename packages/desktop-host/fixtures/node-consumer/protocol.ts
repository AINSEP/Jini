import type { ProtocolProxyPolicy } from '@jini-ai/desktop-host';

export const policies: ProtocolProxyPolicy[] = [
  { injectHeaders: () => new Headers({ 'x-source': 'desktop' }) },
  { injectHeaders: () => ({ 'x-source': 'desktop' }) },
  { injectHeaders: () => [['x-source', 'desktop']] },
];

// @ts-expect-error This fixture must compile without DOM globals.
export type BrowserDocument = typeof document;

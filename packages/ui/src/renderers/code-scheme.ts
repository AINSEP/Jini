import type { ColorScheme } from '../core/theme/types.js';

const darkScheme = '(prefers-color-scheme: dark)';

export function documentCodeScheme(): ColorScheme {
  if (typeof document === 'undefined') return 'light';
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme === 'dark' || theme === 'light') return theme;
  return window.matchMedia?.(darkScheme)?.matches ? 'dark' : 'light';
}

export function subscribeDocumentCodeScheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const media = window.matchMedia?.(darkScheme);
  media?.addEventListener?.('change', onChange);
  return () => {
    observer.disconnect();
    media?.removeEventListener?.('change', onChange);
  };
}

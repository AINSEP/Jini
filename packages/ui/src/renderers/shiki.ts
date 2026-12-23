/**
 * Syntax-highlighted code fragments for artifact rendering. Verbatim port of
 * `apps/web/src/runtime/shiki.ts` in the origin project — no product-specific
 * logic in the original. See `archived provenance ledger`.
 */
import { loadBrowserChunk } from '@jini-ai/core/stale-chunk';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';
import type { ColorScheme } from '../core/theme/types.js';
import type { BundledLanguage, BundledTheme, HighlighterGeneric } from 'shiki/bundle/web';

type ShikiHighlighter = HighlighterGeneric<BundledLanguage, BundledTheme>;

const CACHE_MAX = 128;

// The origin project's list also requested 'rust', 'go', 'swift', 'ruby', 'diff',
// 'toml', 'dockerfile' — this package's pinned `shiki` version's
// `bundle/web` (a deliberately size-trimmed, browser-focused subset) does
// not ship grammars for those, so they're dropped here rather than typed
// around with a cast that would fail at runtime. See `archived provenance ledger`.
function loadHighlighter(): Promise<ShikiHighlighter> {
  return loadOptionalPeer({ feature: 'Syntax highlighting', dependency: 'shiki', load: () => loadBrowserChunk(() => import('shiki/bundle/web'), typeof window === 'undefined' ? undefined : window) }).then(({ createHighlighter }) =>
    createHighlighter({
      themes: ['github-light-default', 'github-dark-default'],
      langs: [
        'javascript', 'typescript', 'tsx', 'jsx', 'html', 'css', 'json',
        'python', 'bash', 'shell', 'markdown', 'yaml', 'sql',
        'java', 'c', 'cpp', 'php', 'xml', 'graphql',
      ],
    }),
  );
}

function isDarkMode(): boolean {
  if (typeof document === 'undefined') return false;
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** One lazily loaded shiki highlighter plus its bounded HTML cache. */
export interface CodeHighlighter {
  highlight(required: { code: string; lang: string }, optional?: { scheme?: ColorScheme }): Promise<string>;
}

/**
 * Create a highlighter that owns its grammar engine and cache, so a host (or a test) can hold
 * one per surface and drop it with that surface. The engine loads on first use, once per instance.
 * @complexity O(code length) per uncached highlight; cache bounded at CACHE_MAX entries (FIFO eviction).
 */
export function createCodeHighlighter(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): CodeHighlighter {
  let highlighterPromise: Promise<ShikiHighlighter> | null = null;
  const cache = new Map<string, string>();
  async function highlight({ code, lang }: { code: string; lang: string }, { scheme }: { scheme?: ColorScheme } = {}): Promise<string> {
    const dark = scheme === undefined ? isDarkMode() : scheme === 'dark';
    const cacheKey = `${dark ? 'd' : 'l'}:${lang}:${code}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    highlighterPromise ??= loadHighlighter();
    const highlighter = await highlighterPromise;
    if (!highlighter.getLoadedLanguages().includes(lang as BundledLanguage)) return '';

    const html = highlighter.codeToHtml(code, {
      lang: lang as BundledLanguage,
      theme: dark ? 'github-dark-default' : 'github-light-default',
    });
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    cache.set(cacheKey, html);
    return html;
  }
  return { highlight };
}

// Callers that pass no highlighter keep the historical behaviour: one engine and cache shared by
// every such call, so grammars load once rather than per call.
const defaultCodeHighlighter = createCodeHighlighter();

export async function highlightCode({ code, lang }: { code: string; lang: string }, { highlighter = defaultCodeHighlighter }: { highlighter?: CodeHighlighter } = {}): Promise<string> {
  return highlighter.highlight({ code, lang });
}

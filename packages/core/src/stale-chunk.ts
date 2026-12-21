const RELOAD_WINDOW_MS = 30_000;
const CHUNK_MESSAGE = /^(?:Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module)\b|^Loading (?:CSS )?chunk .+ failed\b/i;

/** Browser and bundler diagnostics for a failed dynamic import. */
export function isStaleChunkError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ChunkLoadError' || CHUNK_MESSAGE.test(error.message));
}

/** Claim the reload before navigating, so sibling boundaries and the next document share the guard. */
export function tryReloadStaleChunk(browser: { location: Pick<Location, 'href' | 'reload'>; sessionStorage: Pick<Storage, 'getItem' | 'setItem'> } = window): boolean {
  const key = `jini:stale-chunk:${browser.location.href}`;
  const now = Date.now();
  try {
    const previous = browser.sessionStorage.getItem(key);
    // Keep the guard for the full interval, including when the clock moves backwards.
    if (previous !== null && now - Number(previous) < RELOAD_WINDOW_MS) return false;
    browser.sessionStorage.setItem(key, String(now));
  } catch {
    // Without persistent storage it is unsafe to reload automatically.
    return false;
  }
  browser.location.reload();
  return true;
}

export function staleChunkTitle(appName?: string): string {
  const name = appName?.trim() || document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content.trim();
  return `${name || 'This app'} was updated`;
}

export const STALE_CHUNK_MESSAGE = 'This tab is running an older version. Reload to get the new one.';

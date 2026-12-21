interface ReloadBrowser {
  location: { href: string; reload(): void };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

const RELOAD_WINDOW_MS = 30_000;
const CHUNK_MESSAGE = /^(?:Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module)\b|^Loading (?:CSS )?chunk .+ failed\b/i;

/** Browser and bundler diagnostics for a failed dynamic import. */
export function isStaleChunkError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ChunkLoadError' || CHUNK_MESSAGE.test(error.message));
}

/** Claim the reload before navigating, so sibling boundaries and the next document share the guard. */
export function tryReloadStaleChunk(browser: ReloadBrowser | undefined): boolean {
  // Server-side rendering has no browser session.
  if (!browser) return false;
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

export function reloadCurrentTab(browser: Pick<ReloadBrowser, 'location'>): void {
  browser.location.reload();
}

export function staleChunkTitle(appName?: string, branding?: {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
}): string {
  const name = appName?.trim() || branding?.querySelector('meta[name="application-name"]')?.getAttribute('content')?.trim();
  return `${name || 'This app'} was updated`;
}

export const STALE_CHUNK_MESSAGE = 'This tab is running an older version. Reload to get the new one.';

/** Keep asynchronous browser actions on their existing error path after attempting recovery. */
export async function loadBrowserChunk<T>(load: () => Promise<T>, browser: ReloadBrowser | undefined): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isStaleChunkError(error)) tryReloadStaleChunk(browser);
    throw error;
  }
}

export function loadErrorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  // Some thrown objects cannot be coerced to text. Keep the recovery UI available.
  return typeof error === 'string' ? error : 'No error message was provided.';
}

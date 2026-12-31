/**
 * Register once in a browser test file. Inject Playwright's chromium and the runner's afterAll.
 * Each test can open a fresh context on the shared browser. The runner owns final cleanup.
 * @example const getBrowser = createChromiumFixture({ chromium, afterAll });
 */
export function createChromiumFixture<Browser extends { close(): Promise<void> }>(
  { chromium, afterAll }: {
    chromium: { launch(options: { args: string[] }): Promise<Browser> };
    afterAll: (cleanup: () => Promise<void>) => void;
  },
  _optional: Record<string, never> = {},
): () => Promise<Browser> {
  let pending: Promise<Browser> | undefined;
  let closed = false;
  afterAll(async () => {
    if (closed) return;
    closed = true;
    // A launch failure belongs to its caller. Close failures must still fail teardown.
    if (!pending) return;
    const [launch] = await Promise.allSettled([pending]);
    if (launch.status === 'fulfilled') await launch.value.close();
  });
  return async () => {
    if (closed) throw new Error('The Chromium fixture is closed.');
    pending ??= chromium.launch({ args: ['--mute-audio'] });
    return pending;
  };
}

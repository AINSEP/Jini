/**
 * Browser-host gate shared by the real-browser `node:test` files in this folder. They need the
 * `playwright` package and a Chromium binary, which a browser host supplies (see the 2026-11-06
 * runner note in `cloud/reports/tests-jini.md`) but the workspace test job does not: there the
 * import used to crash with a bare ERR_MODULE_NOT_FOUND. Without a browser the check is skipped
 * with a reason saying what is missing; set JINI_REQUIRE_BROWSER_TESTS=1 on a browser host to turn
 * that skip into a failure so the check can never silently stop running there.
 */
import { createRequire } from 'node:module';

const REQUIRE_BROWSER_ENV = 'JINI_REQUIRE_BROWSER_TESTS';

async function loadPlaywright() {
  const moduleName = 'playwright';
  try {
    return await import(moduleName);
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  // ESM resolution ignores NODE_PATH, so a host-wide (global) Playwright is only reachable through
  // CommonJS resolution.
  try {
    return createRequire(import.meta.url)(moduleName);
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

function skipOrFail(t, reason) {
  const message = `${reason}. This real-browser check needs a host with Playwright and Chromium (CHROMIUM_PATH may point at the binary).`;
  if (process.env[REQUIRE_BROWSER_ENV] === '1') throw new Error(`${message} ${REQUIRE_BROWSER_ENV}=1 makes a missing browser a failure.`);
  t.skip(message);
  return null;
}

/** Launches headless Chromium, closed after the test; returns null (test skipped) when no browser host is present. */
export async function launchChromiumOrSkip(t) {
  const playwright = await loadPlaywright();
  if (!playwright) return skipOrFail(t, "The 'playwright' package is not installed here");
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  } catch (error) {
    if (!/Executable doesn't exist/.test(String(error?.message))) throw error;
    return skipOrFail(t, 'Playwright is installed but has no Chromium binary here');
  }
  t.after(() => browser.close());
  return browser;
}

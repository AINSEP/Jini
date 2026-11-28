import path from "node:path";
import { createRequire } from "node:module";
import { CliUsageError } from "./main-guard.mjs";

// Resolve Playwright from wherever it can actually be found:
//   1. relative to this script (covers a checkout that has its own dep);
//   2. relative to the process cwd (covers `npm i -D playwright` in the
//      project — the normal fix inside the host platform, where these scripts are
//      staged under `.od-skills/<plugin>/scripts/` but run from the project
//      root);
//   3. AGENT_PLAYWRIGHT_PATH — an explicit package-dir escape hatch.
// The resolvers and env are injectable ports (defaults: the real `require`
// relative to this file / the cwd, and `process.env`) so the fallback order
// can be verified without Playwright installed.
export function loadPlaywright({
  requireFromScript = createRequire(import.meta.url),
  requireFromCwd = createRequire(path.join(process.cwd(), "noop.js")),
  env = process.env,
} = {}) {
  const attempts = [
    () => requireFromScript("playwright"),
    () => requireFromCwd("playwright"),
    () => {
      const p = env.AGENT_PLAYWRIGHT_PATH;
      if (!p) throw new Error("AGENT_PLAYWRIGHT_PATH unset");
      return requireFromScript(p);
    },
  ];
  for (const attempt of attempts) {
    try {
      return attempt();
    } catch {
      // Try next candidate.
    }
  }
  throw new CliUsageError(
    "Playwright not found. Fix (run in the project root, once per project):\n" +
      "  npm install -D playwright\n" +
      "Then re-run this script. If launch later fails with a missing-browser " +
      "error AND no local Chrome exists, also run: npx playwright install chromium " +
      "(with a system Chrome installed the scripts fall back to channel:\"chrome\" " +
      "automatically — no download needed). AGENT_PLAYWRIGHT_PATH=<playwright package dir> " +
      "also works when a shared install exists.",
  );
}

// Bundled Chromium first, then the system Chrome channel. When both fail, runCli would print only
// the class of Playwright's error (its text can quote paths), so the agent would never learn the fix:
// fixed install words go out as a CliUsageError, and the first (more useful) error stays as its cause.
export async function launchChromium({ chromium }, _optional = {}) {
  try {
    return await chromium.launch({ headless: true });
  } catch (firstError) {
    try {
      return await chromium.launch({ headless: true, channel: "chrome" });
    } catch {
      throw new CliUsageError(
        "Chromium could not start. Run `npx playwright install chromium` in the project root, then re-run.",
        { cause: firstError },
      );
    }
  }
}

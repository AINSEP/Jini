/**
 * Pull-request check: every screen folder has a `screen.json`, so the capability table can list it.
 *
 * Usage: node --import tsx scripts/check-screen-declarations.ts
 */
import { checkScreenDeclarations } from './lib/capability-screens.js';
import { isMainModule } from './lib/is-main-module.js';
import { REPO_ROOT } from './lib/walk-imports.js';

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  const violations = checkScreenDeclarations(REPO_ROOT);
  for (const violation of violations) console.error(`[${violation.rule}] ${violation.file}: ${violation.reason}`);
  if (violations.length) process.exitCode = 1;
  else console.log('[screen-declaration] ok');
}

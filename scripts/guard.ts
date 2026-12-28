/**
 * Jini repo guard — aggregates the boundary + neutrality checks.
 * Run via `pnpm guard`. See ADS-memory/reports/jini-port/extraction-plan.md §7 (guardrails) and §12 C-series.
 *
 * STATUS (2026-07-19 hardening pass): `checkEngineBoundaries` and `checkProtocolPurity` are
 * real (R1/R2/R3/R5/R6/R7/R8 — see their own module docs), replacing the literal `return []`
 * stubs the 2026-07-19 swarm-consensus debate found (guard printed "ok" unconditionally for
 * weeks; see ADS-memory/reports/swarm-consensus/runs/2026-07-19T1632-consensus-report.md).
 * Two rules from the original TODO list are still genuinely unimplemented, not silently
 * dropped — see the bottom of this file.
 *
 * `checkAgenticDomPurity` (R9, added 2026-07-26 alongside the `@jini-ai/agentic` extraction) is a
 * third, narrower check: it protects the `packages/agentic` DOM-free/DOM-split *configuration*
 * (tsconfig.json vs. tsconfig.dom.json), not an import-graph or string-content rule like the
 * other two — see its own module doc for why source-scanning would be the wrong tool here.
 *
 * `checkChatPanePublicSurface` (R10, added 2026-08-05 for REF-001 Step D) is a fourth check —
 * ENFORCING as of 2026-08-05, having shipped disabled/reporting-only for one review cycle first
 * (see its own module doc). Landed disabled while `features/chat-pane/**` was still mid-restructure
 * by a concurrent agent and REF-001 §1 (does `ChatPane` stay in the generic barrel at all) was still
 * open; both settled the same day. Its first real run found 3 genuine findings across 8 call sites
 * — one (`createFakeChatTransport`) was a scope bug in the check itself (flagging a test file
 * reaching for a documented test-only double; fixed by excluding `__tests__/**` from the scan) and
 * two (`definedProps`, `useLatestOperation`) were real gaps, resolved by exporting both from
 * `index.ts` rather than narrowing scope — see ADS-memory/reports/refactor/2026-08-05-ref-001-steps-bcd-proposal.md
 * §9 for the reasoning on each.
 *
 * `checkModelFallbackFreshness` (R13, added 2026-09-05) is a seventh check, and the only one whose
 * subject is DATA rather than structure: a runtime def's hardcoded `fallbackModels` list is what a
 * model picker renders when no live source answers, and such a list has no other way to fail when it
 * drifts from the vendor's own. It went undetected for months that `defs/claude/index.ts` listed no Fable
 * model at all. Two of its three rules need no credential and no network; the third consults a
 * locally installed CLI when there is one and SKIPS VISIBLY (naming the def and the reason on
 * stdout) when there is not, so it never fails for the absence of a tool and never passes silently.
 * See its own module doc for the MF1/MF2/MF3 rules and exactly what it does unauthenticated.
 *
 * `checkExtensionlessImports` (R11, added 2026-08-05) is a fifth check, shipped ENFORCING
 * immediately, not disabled-first like R10 — R10's disabled period existed because a concurrent
 * agent was mid-restructuring the exact tree it checks; no such concurrent-edit risk applies here.
 * Found by REF-001 Step C's hardened tarball-execution check (import the real packed tarball, not
 * just `require.resolve` it): `@jini-ai/ui`'s `Toast.js` reached `./Icon` with no extension, which
 * resolves under a bundler (Vite, Vitest) but throws `ERR_MODULE_NOT_FOUND` under plain Node ESM.
 * Investigating found it wasn't `ui`-specific — `tsconfig.base.json`'s repo-wide
 * `moduleResolution: "Bundler"` lets every package's typechecker accept this. Fixed the 21 real
 * sites found (10 in `ui`, 11 in `renderers-react`) in the same change that adds this check. See
 * `check-extensionless-imports.ts`'s own module doc for two false-positive classes this check
 * deliberately does NOT flag (import-shaped text inside a string literal; a package's own
 * tsconfig-excluded, separately-built vendored subtree) and why both are correct to exclude.
 *
 * `checkRuntimeCycles` (R14, added 2026-11-16) fails on a runtime module cycle in any package's
 * `src`: modules that load each other in the emitted JavaScript. It runs dependency-cruiser with
 * `scripts/runtime-cycles.depcruise.mjs`, which reads imports after compilation with the base
 * tsconfig, because under `verbatimModuleSyntax` an inline `import { type X }` still loads the
 * module. One known cycle is recorded in `scripts/runtime-cycle-debt.json` (shrink-only). Its
 * fixtures live in `scripts/lib/runtime-cycles-self-test.ts` and run with the other self-tests.
 *
 * Fail-closed guarantee: before trusting any check against the real repo, `runGuardSelfTest`
 * runs all five against known-bad fixtures and refuses to report "ok" on the real repo unless the
 * checks demonstrably still catch what they're supposed to. This is what makes "silently
 * regress to a no-op again" a self-test failure instead of a silent false "ok."
 */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { scanCiWorkflows } from '../packages/devops/src/ci-workflow/repository.js';
import { checkAgenticDomPurity } from './check-agentic-dom-purity.js';
import { checkCapabilities } from './check-capabilities.js';
import { checkCapabilityManifest } from './generate-capabilities.js';
import { checkShippedTools } from './generate-shipped-tool-ids.js';
import { checkChatPanePublicSurface } from './check-chatpane-public-surface.js';
import { checkDriverIsolation } from './check-driver-isolation.js';
import { checkHardwiring } from './check-hardwiring.js';
import { checkEnvAccess } from './check-env-access.js';
import { checkEngineBoundaries } from './check-engine-boundaries.js';
import { checkExportMaps } from './check-export-maps.js';
import { checkErrorDisclosureCallers } from './check-error-disclosure-callers.js';
import { checkExtensionlessImports } from './check-extensionless-imports.js';
import { checkModuleContract } from './check-module-contract.js';
import { checkKyselyIsolation } from './check-kysely-isolation.js';
import { checkModelFallbackFreshness } from './check-model-fallback-freshness.js';
import { checkProtocolPurity } from './check-protocol-purity.js';
import { checkRuntimeCycles } from './check-runtime-cycles.js';
import { checkToolDescriptions } from './check-tool-descriptions.js';
import { checkVendorNeutral } from './check-vendor-neutral.js';
import { checkSourceNeutrality } from './lib/source-neutrality.js';
import { checkPackageLayers } from './check-package-layers.js';
import { checkPackageVariants } from './check-package-variants.js';
import { checkPluginPackages } from './check-plugin-packages.js';
import { REPO_ROOT } from './lib/walk-imports.js';
import { checkPublishedRuntimeImports } from './check-published-runtime-imports.js';
import { checkSubpathIsolation } from './check-subpath-isolation.js';
import { runKyselyIsolationSelfTest } from './lib/kysely-isolation-self-test.js';
import { runPublishHygieneSelfTest } from './lib/publish-hygiene-self-test.js';
import { runRuntimeCycleSelfTest } from './lib/runtime-cycles-self-test.js';
import { runGuardSelfTest } from './lib/self-test.js';

function localArtifactBytes(path: string): number {
  const stat = lstatSync(path);
  // Symlinks can point to data outside scratch, which should not count toward its size.
  if (stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  return readdirSync(path).reduce((total, name) => total + localArtifactBytes(join(path, name)), 0);
}

function warnLocalArtifactSize(): void {
  const memory = join(REPO_ROOT, 'ADS-memory');
  const path = join(memory, '.local-artifacts');
  try {
    // Avoid traversing a symlink at either level of the scratch root.
    if (!lstatSync(memory).isDirectory()) return;
    const bytes = localArtifactBytes(path);
    if (bytes > 1_000_000_000) {
      console.warn(
        `[guard] warning: ADS-memory/.local-artifacts uses ${(bytes / 1_000_000_000).toFixed(2)} GB (${bytes} bytes). `
        + 'Preview cleanup from the repo root with node scripts/clean-local-artifacts.mjs --repo .',
      );
    }
  } catch {
    // Missing, inaccessible, or concurrently removed scratch files must never fail guard.
  }
}

async function main() {
  warnLocalArtifactSize();
  const selfTestFailures = await runGuardSelfTest();
  for (const expectation of runPublishHygieneSelfTest()) selfTestFailures.push({ expectation, detail: 'publish hygiene fixture' });
  for (const expectation of runRuntimeCycleSelfTest()) selfTestFailures.push({ expectation, detail: 'runtime cycle fixture' });
  for (const expectation of runKyselyIsolationSelfTest()) selfTestFailures.push({ expectation, detail: 'Kysely isolation fixture' });
  if (selfTestFailures.length) {
    console.error('[guard] SELF-TEST FAILED — refusing to trust the checks against the real repo.');
    for (const f of selfTestFailures) {
      console.error(`[guard] self-test: ${f.expectation}`);
    }
    console.error(
      '\nA guard check no longer detects a known-bad fixture (scripts/lib/self-test.ts). This is' +
        ' exactly the failure mode that let guard.ts print "ok" unconditionally for weeks — see' +
        ' the self-test file before touching check-engine-boundaries.ts / check-protocol-purity.ts' +
        ' / check-agentic-dom-purity.ts.',
    );
    process.exit(1);
  }

  const results = [
    scanCiWorkflows(REPO_ROOT).map(finding => ({
      rule: finding.rule, file: finding.file, reason: `[job ${finding.job}, step ${finding.step}] ${finding.reason}`,
    })),
    await checkEngineBoundaries(),
    checkSourceNeutrality(),
    checkPackageLayers(),
    checkPackageVariants({ repoRoot: REPO_ROOT }),
    checkPluginPackages({ repoRoot: REPO_ROOT }),
    checkSubpathIsolation(),
    await checkPublishedRuntimeImports({ repoRoot: REPO_ROOT }),
    await checkProtocolPurity(),
    // domSubdir override: the DOM-bearing tree moved from src/dom to src/core/dom (see
    // 070311a07^:packages/agentic/source-map.md's "The DOM split") when the ./core export subpath was added;
    // the check's own default stays src/dom for scripts/lib/self-test.ts's fixtures — see
    // CheckAgenticDomPurityOptions.domSubdir's doc in check-agentic-dom-purity.ts.
    await checkAgenticDomPurity({ domSubdir: 'src/core/dom' }),
    await checkChatPanePublicSurface(),
    await checkExtensionlessImports(),
    await checkDriverIsolation(),
    checkHardwiring(),
    checkEnvAccess(),
    await checkModelFallbackFreshness(),
    checkRuntimeCycles({ repoRoot: REPO_ROOT }),
    // R15: daemon/server name no vendor CLI; shrink-only debt until K02-K05 move the vendor code. Pinned in scripts/__tests__/check-vendor-neutral.test.ts.
    checkVendorNeutral({ repoRoot: REPO_ROOT }),
    checkKyselyIsolation({ repoRoot: REPO_ROOT }, {
      baseRef: process.env.KYSELY_ISOLATION_BASE_REF || 'HEAD',
      firstCommit: process.env.KYSELY_ISOLATION_FIRST_PUSH_COMMIT || '',
    }),
    checkModuleContract({ repoRoot: REPO_ROOT }),
    checkToolDescriptions({ repoRoot: REPO_ROOT }, {
      baseRef: process.env.TOOL_DESCRIPTION_BASE_REF,
      firstCommit: process.env.TOOL_DESCRIPTION_FIRST_PUSH_COMMIT,
    }),
    // R14: reviewed callers of `tracker: 'skip'` (see the check's module doc).
    // Proven on known-bad files in scripts/__tests__/check-error-disclosure-callers.test.ts, not in runGuardSelfTest.
    checkErrorDisclosureCallers(),
    // CAPABILITIES.md names every public export and nothing else; proven in scripts/__tests__/check-capabilities.test.ts.
    checkCapabilities({ repoRoot: REPO_ROOT }),
    checkCapabilityManifest(REPO_ROOT),
    checkShippedTools(REPO_ROOT),
    // Large exports maps stay compact and resolve exactly public-exports.json; proven in scripts/__tests__/exports-map.test.ts.
    checkExportMaps(),
    // TODO: vocabulary-firewall check (foundry/automation/** must not import engine domain types) —
    // genuinely unimplemented, not covered by either check above (both are scoped to packages/).
    // TODO: residual-JS allowlist — genuinely unimplemented; scope not yet specified precisely
    // enough to build without guessing.
  ];
  const violations = results.flat();

  if (violations.length) {
    for (const v of violations) console.error(`[guard] ${v.rule} ${v.file}: ${v.reason}`);
    console.error(`\n${violations.length} guard violation(s).`);
    process.exit(1);
  }
  console.log(
    '[guard] ok — self-test passed (checks proven against known-bad fixtures) and zero violations' +
      ' found in packages/. Vocabulary-firewall and residual-JS-allowlist checks are still TODO.',
  );
}
main();

import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

const { checkModuleContract, checkKyselyIsolation, runKyselyIsolationSelfTest } = vi.hoisted(() => ({
  checkModuleContract: vi.fn(() => []),
  checkKyselyIsolation: vi.fn(() => []),
  runKyselyIsolationSelfTest: vi.fn(() => []),
}));

// The command owns orchestration and reporting; guard behavior has real fixture suites.
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  readFileSync: () => '{"violations":[]}',
}));
vi.mock('../check-agentic-dom-purity.js', () => ({ checkAgenticDomPurity: () => [] }));
vi.mock('../check-chatpane-public-surface.js', () => ({ checkChatPanePublicSurface: () => [] }));
vi.mock('../check-driver-isolation.js', () => ({ checkDriverIsolation: () => [] }));
vi.mock('../check-hardwiring.js', () => ({ checkHardwiring: () => [] }));
vi.mock('../check-env-access.js', () => ({ checkEnvAccess: () => [] }));
vi.mock('../check-engine-boundaries.js', () => ({ checkEngineBoundaries: () => [] }));
vi.mock('../check-extensionless-imports.js', () => ({ checkExtensionlessImports: () => [] }));
vi.mock('../check-module-contract.js', () => ({ checkModuleContract }));
vi.mock('../check-kysely-isolation.js', () => ({ checkKyselyIsolation }));
vi.mock('../check-model-fallback-freshness.js', () => ({ checkModelFallbackFreshness: () => [] }));
vi.mock('../check-protocol-purity.js', () => ({ checkProtocolPurity: () => [] }));
vi.mock('../check-runtime-cycles.js', () => ({ checkRuntimeCycles: () => [] }));
vi.mock('../check-package-layers.js', () => ({ checkPackageLayers: () => [] }));
vi.mock('../check-plugin-packages.js', () => ({ checkPluginPackages: () => [] }));
vi.mock('../check-subpath-isolation.js', () => ({ checkSubpathIsolation: () => [] }));
vi.mock('../lib/source-neutrality.js', () => ({ checkSourceNeutrality: () => [] }));
vi.mock('../lib/publish-hygiene-self-test.js', () => ({ runPublishHygieneSelfTest: () => [] }));
vi.mock('../lib/runtime-cycles-self-test.js', () => ({ runRuntimeCycleSelfTest: () => [] }));
vi.mock('../lib/kysely-isolation-self-test.js', () => ({ runKyselyIsolationSelfTest }));
vi.mock('../lib/self-test.js', () => ({ runGuardSelfTest: () => [] }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('runs the Kysely check and its self-test before reporting success', async () => {
  const originalArgv = process.argv;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('unexpected process exit'); });
  vi.stubEnv('KYSELY_ISOLATION_BASE_REF', 'pr-base');
  vi.stubEnv('KYSELY_ISOLATION_FIRST_PUSH_COMMIT', 'first-push-commit');
  process.argv = [process.execPath, fileURLToPath(new URL('../check-guard-drift.ts', import.meta.url))];
  try {
    await import('../check-guard-drift.js');
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(
      '[guard:drift] ok — 0 new guard violations (0 total, 0 in baseline).',
    ));
    expect(runKyselyIsolationSelfTest).toHaveBeenCalledOnce();
    expect(checkKyselyIsolation).toHaveBeenCalledOnce();
    expect(checkKyselyIsolation).toHaveBeenCalledWith(
      { repoRoot: expect.any(String) }, { baseRef: 'pr-base', firstCommit: 'first-push-commit' },
    );
    expect(checkModuleContract).toHaveBeenCalledExactlyOnceWith(
      { repoRoot: expect.any(String) }, { baseRef: 'pr-base', firstCommit: 'first-push-commit' },
    );
    expect(error).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  } finally {
    process.argv = originalArgv;
  }
});

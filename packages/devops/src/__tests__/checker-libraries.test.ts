import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('node:module');
  vi.resetModules();
});

/** Make `require(<missing>)` fail the way Node reports a package that was never installed. */
function uninstall(missing: string): void {
  vi.resetModules();
  vi.doMock('node:module', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:module')>();
    return {
      ...actual,
      createRequire: (from: string | URL) => {
        const real = actual.createRequire(from);
        return Object.assign((id: string) => {
          if (id !== missing) return real(id) as unknown;
          throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
        }, real);
      },
    };
  });
}

const cases = [
  { entry: 'host checks over syntax', load: () => import('../host-checks/ast.js'), feature: 'Host checks', missing: 'typescript' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: 'eslint' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: '@typescript-eslint/parser' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: 'eslint-plugin-sonarjs' },
  { entry: 'generated-app checks', load: () => import('../generated-app-checks/index.js'), feature: 'Generated-app checks', missing: 'typescript' },
  { entry: 'generated-app checks', load: () => import('../generated-app-checks/index.js'), feature: 'Generated-app checks', missing: 'eslint' },
  { entry: 'Jini-first import reading', load: () => import('../jini-first/imports.js'), feature: 'Jini-first checks', missing: 'typescript' },
];

describe('optional source-check libraries', () => {
  it.each(cases)('$entry names $missing when it is not installed', async ({ load, feature, missing }) => {
    uninstall(missing);
    // Vitest wraps an error thrown while a module loads, so the loader's error is the cause.
    const error = await load().then(() => undefined, (reason: unknown) => reason as Error);
    const thrown = error?.message.includes('could not load') ? error : error?.cause as Error | undefined;
    expect(thrown?.message).toBe(`${feature} could not load ${missing}. It is not installed. Install ${missing} to enable this feature.`);
  });

  it('loads the checks when every library is installed', async () => {
    await expect(import('../host-checks/analyzer.js')).resolves.toHaveProperty('createComplexityAnalyzer');
  });
});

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

// These entries are published subpaths, so importing them must succeed and only running them may fail.
async function scanHooks(): Promise<unknown> {
  const { scanHookSource } = await import('../host-checks/ast.js');
  return scanHookSource('a.tsx', 'export {}');
}

async function checkApp(): Promise<unknown> {
  const { checkGeneratedApp } = await import('../generated-app-checks/index.js');
  return checkGeneratedApp({ sources: { 'a.ts': 'export const a = 1;\n' } });
}

const cases = [
  { entry: 'host checks over syntax', load: scanHooks, feature: 'Host checks', missing: 'typescript' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: 'eslint' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: '@typescript-eslint/parser' },
  { entry: 'the complexity analyzer', load: () => import('../host-checks/analyzer.js'), feature: 'Host checks', missing: 'eslint-plugin-sonarjs' },
  { entry: 'generated-app checks', load: checkApp, feature: 'Generated-app checks', missing: 'typescript' },
  { entry: 'generated-app checks', load: checkApp, feature: 'Generated-app checks', missing: 'eslint' },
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

  it.each([
    ['../host-checks/ast.js', 'typescript'],
    ['../generated-app-checks/index.js', 'typescript'],
    ['../generated-app-checks/index.js', 'eslint'],
    ['../generated-app-checks/oxlint.js', 'typescript'],
  ])('imports %s without %s', async (entry, missing) => {
    uninstall(missing);
    await expect(import(/* @vite-ignore */ entry)).resolves.toBeDefined();
  });

  it('loads the checks when every library is installed', async () => {
    await expect(import('../host-checks/analyzer.js')).resolves.toHaveProperty('createComplexityAnalyzer');
  });
});

/**
 * The libraries behind the source checks. They are large and only the checks need them, so they are
 * optional peers, and a missing one is reported by name. Loading stays synchronous so that the checks
 * keep their synchronous APIs.
 */
import { createRequire } from 'node:module';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

const require = createRequire(import.meta.url);

/** @throws An error naming `typescript` when it is not installed. */
export function loadTypeScript(feature: string): typeof import('typescript') {
  return loadOptionalPeer({ feature, dependency: 'typescript', load: () => require('typescript') as typeof import('typescript') });
}

/**
 * TypeScript for a published check module: importing the module must succeed without the library, so
 * it loads on first use.
 * @throws From the first property read, an error naming `typescript` when it is not installed.
 */
export function deferredTypeScript(feature: string): typeof import('typescript') {
  let library: typeof import('typescript') | undefined;
  return new Proxy({} as typeof import('typescript'), {
    get: (_, key) => {
      library ??= loadTypeScript(feature);
      return Reflect.get(library, key) as unknown;
    },
  });
}

/** @throws An error naming `eslint` when it is not installed. */
export function loadEslint(feature: string): typeof import('eslint') {
  return loadOptionalPeer({ feature, dependency: 'eslint', load: () => require('eslint') as typeof import('eslint') });
}

/** Load TypeScript first: this parser needs it. @throws An error naming the parser when it is not installed. */
export function loadTypeScriptEslintParser(feature: string): typeof import('@typescript-eslint/parser') {
  return loadOptionalPeer({
    feature, dependency: '@typescript-eslint/parser',
    load: () => require('@typescript-eslint/parser') as typeof import('@typescript-eslint/parser'),
  });
}

/** Load TypeScript and ESLint first: these rules need both. @throws An error naming the plugin when it is not installed. */
export function loadSonarjs(feature: string): typeof import('eslint-plugin-sonarjs')['default'] {
  return loadOptionalPeer({
    feature, dependency: 'eslint-plugin-sonarjs',
    load: () => require('eslint-plugin-sonarjs') as typeof import('eslint-plugin-sonarjs')['default'],
  });
}

import { describe, expect, it } from 'vitest';
import { assertPackedModuleClosure } from '../lib/packed-module-closure.js';

const manifest = { name: '@jini-ai/fixture', type: 'module', exports: {
  '.': { types: './dist/index.d.ts', import: './dist/index.js' },
} };

function inspect({ files }: { files: Record<string, string> }): void {
  assertPackedModuleClosure({ manifest, packedPaths: Object.keys(files),
    readFile: ({ path }) => {
      const source = files[path];
      if (source === undefined) throw new Error(`Unexpected read: ${path}`);
      return source;
    } });
}

describe('packed module closure', () => {
  it('rejects an exported runtime whose transitive re-export was omitted from the tarball', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'export * from "./providers/index.js";',
      'dist/index.d.ts': 'export declare const ready: boolean;',
      'dist/providers/index.js': 'export { run } from "./turn.js";',
    } })).toThrow('@jini-ai/fixture: dist/providers/index.js imports missing packed file ./turn.js');
  });

  it('rejects an omitted declaration even when its runtime file ships', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'export const ready = true;',
      'dist/index.d.ts': 'export type { Options } from "./options.js";',
      'dist/options.js': 'export {};',
    } })).toThrow('@jini-ai/fixture: dist/index.d.ts imports missing packed declaration ./options.js');
  });

  it('rejects an omitted lazy runtime import instead of accepting its declaration', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'export const load = () => import("./lazy.js");',
      'dist/index.d.ts': 'export declare const ready: boolean;',
      'dist/lazy.d.ts': 'export declare const value: string;',
    } })).toThrow('@jini-ai/fixture: dist/index.js imports missing packed file ./lazy.js');
  });

  it('accepts cyclic barrels, declaration extension substitution and host-owned dependencies', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'import "react"; export * from "./nested/part.js";',
      'dist/index.d.ts': 'export type { Options } from "./options.js";',
      'dist/options.d.ts': 'export interface Options { child?: import("./nested/part.js").Part }',
      'dist/nested/part.js': 'import "node:fs"; export * from "../index.js";',
      'dist/nested/part.d.ts': 'export interface Part { value: string }',
    } })).not.toThrow();
  });

  it('follows declaration import types and relative reference directives', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'export {};',
      'dist/index.d.ts': '/// <reference path="./ambient.d.ts" />\nexport type Options = import("./options.js").Options;',
      'dist/ambient.d.ts': 'declare const ambient: string;',
    } })).toThrow('@jini-ai/fixture: dist/index.d.ts imports missing packed declaration ./options.js');
    expect(() => inspect({ files: {
      'dist/index.js': 'export {};',
      'dist/index.d.ts': '/// <reference path="./ambient.d.ts" />\nexport {};',
    } })).toThrow('@jini-ai/fixture: dist/index.d.ts imports missing packed declaration ./ambient.d.ts');
  });

  it('checks every conditional and wildcard export, including CSS imports from runtime files', () => {
    const files = new Map([
      ['dist/node.js', 'export {};'], ['dist/browser.js', 'import "./theme.css";'],
      ['dist/features/a.js', 'export * from "./missing.js";'],
    ]);
    const input = { manifest: { name: '@jini-ai/fixture', exports: {
      '.': { node: './dist/node.js', browser: './dist/browser.js' },
      './features/*': './dist/features/*.js',
    } }, packedPaths: [...files.keys()], readFile: ({ path }: { path: string }) => files.get(path)! };
    expect(() => assertPackedModuleClosure(input)).toThrow('dist/browser.js imports missing packed file ./theme.css');
    files.set('dist/theme.css', ':root {}');
    expect(() => assertPackedModuleClosure({ ...input, packedPaths: [...files.keys()] }))
      .toThrow('dist/features/a.js imports missing packed file ./missing.js');
  });

  it('rejects relative imports that escape the packed package', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'import "../../workspace.js";',
      'dist/index.d.ts': 'export {};',
    } })).toThrow('@jini-ai/fixture: dist/index.js imports missing packed file ../../workspace.js');
  });

  it('follows CommonJS require extension and index resolution', () => {
    const files = new Map([
      ['dist/index.cjs', 'module.exports = require("./nested");'],
      ['dist/nested/index.js', 'module.exports = require("../value");'],
      ['dist/value.js', 'module.exports = 42;'],
    ]);
    expect(() => assertPackedModuleClosure({
      manifest: { name: '@jini-ai/fixture', type: 'commonjs', exports: './dist/index.cjs' },
      packedPaths: [...files.keys()], readFile: ({ path }) => files.get(path)!,
    })).not.toThrow();
  });

  it('requires explicit ESM file extensions even when a neighbouring JS file ships', () => {
    expect(() => inspect({ files: {
      'dist/index.js': 'import "./value";',
      'dist/index.d.ts': 'export {};',
      'dist/value.js': 'export const value = 42;',
    } })).toThrow('@jini-ai/fixture: dist/index.js imports missing packed file ./value');
  });
});

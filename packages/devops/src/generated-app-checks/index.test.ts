import { describe, expect, it } from 'vitest';
import { checkGeneratedApp } from './index.js';

describe('generated application checks', () => {
  it('accepts valid local imports and object parameters', async () => {
    expect(await checkGeneratedApp({ sources: {
      'src/index.ts': 'import { label } from "./label.js"; export const render = ({ name }: { name: string }) => label + name;',
      'src/label.ts': 'export const label = "Hello ";',
    } })).toEqual({ ok: true, findings: [] });
  });

  it('reports type errors, cycles, positional parameters, complexity and debugger statements', async () => {
    const branches = Array.from({ length: 11 }, (_, i) => `if (value === ${i}) return ${i};`).join('\n');
    const { findings, ok } = await checkGeneratedApp({ sources: {
      'src/a.ts': `import { value } from './b.js'; export const count: number = "bad"; export function inspect(value: number) {\n${branches}\ndebugger; return value; }`,
      'src/b.ts': 'import { count } from "./a.js"; export const value = count;',
    } });
    expect(ok).toBe(false);
    expect(findings.map(item => item.rule)).toEqual(expect.arrayContaining([
      'TS2322', 'function-shape', 'complexity', 'sonarjs/cognitive-complexity', 'no-debugger', 'no-circular',
    ]));
    expect(findings.find(item => item.rule === 'TS2322')).toEqual({ path: 'src/a.ts', line: 1, rule: 'TS2322', severity: 'error' });
  });

  it('rejects traversal and preserves diagnostics with source suppressions', async () => {
    await expect(checkGeneratedApp({ sources: { '../escape.ts': '' } })).rejects.toThrow('safe relative');
    await expect(checkGeneratedApp({ sources: { 'src/node_modules/hidden.ts': 'debugger;' } })).rejects.toThrow('Dependency files');
    const { findings } = await checkGeneratedApp({ sources: {
      'src/overrides.d.ts': 'declare const n: string;',
      'src/index.ts': '// @ts-nocheck\n// eslint-disable-next-line no-debugger\ndebugger;\nconst n: number = "bad";',
    } });
    expect(findings.map(item => item.rule)).toEqual(expect.arrayContaining(['no-debugger', 'TS2322']));
  });
});

import { expect, it } from 'vitest';
import { runToolScript, ToolScriptError } from '../tool-script.js';

const run = (source: string) => runToolScript({ source, invoke: async () => null, signal: new AbortController().signal });

it('rejects a runaway recursion as a script error and leaves the next run working', async () => {
  for (const source of [
    'const down = n => down(n + 1) + 1; return down(0);',
    'let value = []; for (let i = 0; i < 100000; i++) value = [value]; return value;',
    'const o = {}; o.toJSON = () => JSON.stringify(o); return JSON.stringify(o);',
  ]) {
    await expect(run(source)).rejects.toBeInstanceOf(ToolScriptError);
    await expect(run('return 2;')).resolves.toBe(2);
  }
});

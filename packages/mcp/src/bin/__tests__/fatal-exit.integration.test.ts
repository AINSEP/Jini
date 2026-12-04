import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it.each([
  ['exception', 'Uncaught exception'],
  ['rejection', 'Unhandled rejection'],
] as const)('reports a fatal MCP child %s once and exits nonzero', async (mode, step) => {
  const child = run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { fileURLToPath } from 'node:url';
    const entry = new URL('./src/bin/serve.ts', import.meta.url);
    process.argv[1] = fileURLToPath(entry);
    const baseline = process.listenerCount('uncaughtException');
    const wait = setInterval(() => {
      if (process.listenerCount('uncaughtException') === baseline) return;
      clearInterval(wait);
      const fail = () => { throw new Error('/private/fatal-child-canary'); };
      ${mode === 'exception' ? 'setImmediate(fail);' : 'Promise.resolve().then(fail);'}
    }, 5);
    await import(entry.href);
  `], {
    cwd: new URL('../../../', import.meta.url), timeout: 5000,
    env: {
      ...process.env, JINI_RUN_ID: 'fatal-contract', JINI_DAEMON_URL: 'http://127.0.0.1:9',
      JINI_STARTUP_TOOL_IDS: '[]', JINI_DIAGNOSTIC_TOOL_IDS: '[]', JINI_MESSAGE_RELAY: '0', JINI_COMPONENT_CATALOG: '0',
    },
  });
  await expect(child).rejects.toMatchObject({
    code: 1, stdout: '',
    stderr: new RegExp(String.raw`^jini-mcp: \[incident\] ${step} failed \(error ERR-(?:[A-F0-9]{4}-){3}[A-F0-9]{4}\)\n$`),
  });
}, 10000);

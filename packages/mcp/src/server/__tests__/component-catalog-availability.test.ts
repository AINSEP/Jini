import { expect, it, vi } from 'vitest';
import { serve } from '../../bin/serve.js';
import { assembleRunToolHost } from '../run-tool-host.js';
import type { createMcpToolServer } from '../tool-server.js';

const componentTools = ['search_components', 'describe_component'];

it.each([undefined, true, false])('assembles optional component discovery without changing other tools (enabled: %s)', async componentCatalog => {
  const input = { runId: 'run', resolveBaseUrl: () => 'http://daemon.invalid' };
  const defaults = await assembleRunToolHost(input);
  const fetchImpl = vi.fn<typeof fetch>();
  const assembled = await assembleRunToolHost(input, { fetchImpl, ...(componentCatalog === undefined ? {} : { componentCatalog }) });
  const names = assembled.required.tools.map(tool => tool.name);
  expect(names.filter(name => componentTools.includes(name))).toEqual(componentCatalog === true ? componentTools : []);
  expect(names.filter(name => !componentTools.includes(name))).toEqual(defaults.required.tools.map(tool => tool.name));
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([undefined, '1', '0'])('carries the trusted stdio availability flag to assembly (flag: %s)', async flag => {
  const create = vi.fn<typeof createMcpToolServer>(() => ({ run: async () => {} }));
  await serve({}, { env: { JINI_RUN_ID: 'run', ...(flag === undefined ? {} : { JINI_COMPONENT_CATALOG: flag }) },
    resolveDaemonUrl: async () => 'http://daemon.invalid', createMcpToolServer: create });
  const expected = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'http://daemon.invalid' }, { componentCatalog: flag === '1' });
  expect(create.mock.calls[0]![0].tools.map(tool => tool.name)).toEqual(expected.required.tools.map(tool => tool.name));
});

it.each(['', 'false', 'yes', '2'])('refuses a malformed component availability flag before server construction (%s)', async flag => {
  const create = vi.fn<typeof createMcpToolServer>(() => ({ run: async () => {} }));
  const writeErr = vi.fn();
  const exit = ({ code }: { code: number }): never => { throw new Error(`exit ${code}`); };
  await expect(serve({}, { env: { JINI_RUN_ID: 'run', JINI_COMPONENT_CATALOG: flag },
    createMcpToolServer: create, writeErr, exit })).rejects.toThrow('exit 1');
  expect(writeErr).toHaveBeenCalledExactlyOnceWith({ text: 'jini-mcp: JINI_COMPONENT_CATALOG must be 0 or 1\n' });
  expect(create).not.toHaveBeenCalled();
});

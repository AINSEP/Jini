import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConnectorServerFile } from '../../catalog/connector-file.js';
import { createConnectorFolder, writeConnectorFile } from '../index.js';

const server = {
  name: 'app.linear/linear',
  title: 'Linear',
  description: 'Linear issues',
  version: '1.0.0',
  remotes: [{ type: 'streamable-http', url: 'https://mcp.linear.app/mcp' }],
} satisfies ConnectorServerFile;

let folder: string;
let watcher: ReturnType<typeof createConnectorFolder> | undefined;

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'jini-connectors-')); });
afterEach(async () => {
  watcher?.close();
  watcher = undefined;
  await rm(folder, { recursive: true, force: true });
});

it('reads server files, multi-server client blocks and actionable errors in one snapshot', async () => {
  await writeFile(join(folder, 'linear.json'), JSON.stringify(server));
  await writeFile(join(folder, 'desktop.json'), JSON.stringify({ mcpServers: {
    notion: { url: 'https://mcp.notion.com/mcp' },
    stdio: { command: 'example', args: ['one argument'] },
  } }));
  await writeFile(join(folder, 'broken.json'), '{');
  await writeFile(join(folder, 'invalid.json'), JSON.stringify({ ...server, version: 1 }));
  watcher = createConnectorFolder(folder);
  expect(watcher.list()).toMatchObject([
    { file: 'broken.json', code: 'CONNECTOR_FILE_INVALID_JSON', message: 'Expected a valid JSON connector object' },
    { file: 'desktop.json', listing: { title: 'notion', remoteUrl: 'https://mcp.notion.com/mcp', source: 'folder' } },
    { file: 'desktop.json', listing: { title: 'stdio', transport: 'local', source: 'folder' } },
    { file: 'invalid.json', code: 'CONNECTOR_FILE_INVALID_SERVER', message: expect.stringContaining('version') },
    { file: 'linear.json', listing: { title: 'Linear', version: '1.0.0', source: 'folder' } },
  ]);
});

it('publishes unique complete files and observes edits and deletions', async () => {
  watcher = createConnectorFolder(folder, 10);
  const live = watcher;
  const notify = vi.fn();
  const unsubscribe = live.subscribe(notify);
  const [first, second] = await Promise.all([writeConnectorFile(folder, server), writeConnectorFile(folder, server)]);
  expect(first).not.toBe(second);
  expect(basename(first)).toMatch(/^app-linear-linear-.*\.json$/);
  expect(JSON.parse(await readFile(first, 'utf8'))).toMatchObject({ ...server, $schema: expect.stringContaining('server.schema.json') });
  await vi.waitFor(() => expect(live.list()).toHaveLength(2));
  expect(notify).toHaveBeenCalled();
  await writeFile(first, JSON.stringify({ ...server, version: '2.0.0' }));
  await vi.waitFor(() => expect(live.list()).toContainEqual(expect.objectContaining({
    file: basename(first), listing: expect.objectContaining({ version: '2.0.0' }),
  })));
  unsubscribe();
  notify.mockClear();
  await rm(second);
  await vi.waitFor(() => expect(live.list()).toHaveLength(1));
  expect(notify).not.toHaveBeenCalled();
});

import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLaunchTempDirectory, sweepLaunchTempDirectories } from '../launch-temp.js';

let parent: string;
// The sweeper refuses a parent reached through a link, which the macOS temp folder is (/var).
beforeEach(async () => { parent = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'launch-test-'))); });
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(parent, { recursive: true, force: true });
});

const allocate = (name = 'jini-') => createLaunchTempDirectory({ prefix: join(parent, name) });
const marker = (dir: string) => join(dir, '.jini-owner.json');
async function change(dir: string, properties: object) {
  const original = JSON.parse(await fs.readFile(marker(dir), 'utf8'));
  await fs.writeFile(marker(dir), JSON.stringify({ ...original, ...properties }));
}
const gone = { pid: 2147483647 };

it('retains unmarked, malformed, copied, unrelated and live directories', async () => {
  const live = await allocate();
  const bare = await fs.mkdtemp(join(parent, 'jini-'));
  const bad = await allocate();
  await fs.writeFile(marker(bad), '{');
  const unrelated = await allocate('jini-other-');
  await change(unrelated, gone);
  const copied = await allocate();
  await fs.copyFile(marker(unrelated), marker(copied));
  const before = await fs.readdir(parent);
  await sweepLaunchTempDirectories({ parent, report: vi.fn() });
  expect(await fs.readdir(parent)).toEqual(before);
  expect(await fs.stat(live)).toBeDefined();
  expect(await fs.readdir(bare)).toEqual([]);
});

it('keeps a directory when the process probe is denied', async () => {
  const dir = await allocate();
  await change(dir, gone);
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
  await sweepLaunchTempDirectories({ parent, report: vi.fn() });
  expect(kill).toHaveBeenCalledWith(gone.pid, 0);
  expect(await fs.stat(dir)).toBeDefined();
});

it('keeps directories whose user differs from the process user', async () => {
  const dir = await allocate();
  await change(dir, gone);
  if (process.getuid) vi.spyOn(process as { getuid: () => number }, 'getuid').mockReturnValue(process.getuid() + 1);
  else vi.spyOn(fs, 'lstat').mockRejectedValue(new Error('unknown owner'));
  await sweepLaunchTempDirectories({ parent, report: vi.fn() });
  expect(await fs.stat(dir)).toBeDefined();
});

it('identifies PID reuse by the kernel start time', async () => {
  const dir = await allocate();
  const { start } = JSON.parse(await fs.readFile(marker(dir), 'utf8'));
  await change(dir, { start: start.replace(/\d+$/, '1') });
  await sweepLaunchTempDirectories({ parent, report: vi.fn() });
  await expect(fs.stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not traverse a linked parent, candidate, marker or nested link', async () => {
  const target = await fs.mkdtemp(join(parent, 'keep-'));
  const linked = await allocate();
  await change(linked, gone);
  await fs.rename(marker(linked), join(target, 'record'));
  await fs.symlink(join(target, 'record'), marker(linked));
  const alias = join(parent, 'jini-ABCdef');
  await fs.symlink(target, alias, 'dir');
  const dir = await allocate();
  await change(dir, gone);
  await fs.symlink(target, join(dir, 'nested'), 'dir');
  const rootLink = join(parent, 'alias');
  await fs.symlink(parent, rootLink, 'dir');
  await sweepLaunchTempDirectories({ parent: rootLink, report: vi.fn() });
  expect(await fs.stat(dir)).toBeDefined();
  await sweepLaunchTempDirectories({ parent, report: vi.fn() });
  await expect(fs.stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await fs.lstat(alias)).isSymbolicLink()).toBe(true);
  expect((await fs.lstat(marker(linked))).isSymbolicLink()).toBe(true);
  expect(await fs.readdir(target)).toEqual(['record']);
});

it('reports the original removal error and continues to the next owner', async () => {
  const first = await allocate('jini-claude-config-run-');
  const second = await allocate('jini-codex-home-run-');
  await change(first, gone);
  await change(second, gone);
  const report = vi.fn();
  const failure = new Error('device is busy');
  const remove = vi.fn<typeof fs.rm>().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
  await sweepLaunchTempDirectories({ parent, report }, { remove });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledWith(failure);
});

it('keeps the original owner write failure as the cause when rollback also fails', async () => {
  const original = new Error('write');
  const rollback = new Error('remove');
  vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(original);
  vi.spyOn(fs, 'rmdir').mockRejectedValueOnce(rollback);
  await expect(allocate()).rejects.toMatchObject({ cause: original, errors: [original, rollback] });
});

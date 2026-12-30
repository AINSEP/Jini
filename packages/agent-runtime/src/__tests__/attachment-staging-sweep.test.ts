import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { stageCliAttachments, sweepStaleCliAttachments } from '../attachment-staging.js';

const roots: string[] = [];
async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'sweep-test-'));
  roots.push(root);
  return root;
}
let directory: string;
beforeEach(async () => { directory = await temporaryRoot(); });
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const attachments = [{ bytes: Uint8Array.of(1), mime: 'text/plain' }];
const longAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

/** The owner prefix this process stages under, with the pid swapped for another. */
async function folderNameFor(pid: number): Promise<string> {
  const staged = await stageCliAttachments({ attachments }, { directory: await temporaryRoot() });
  const name = basename(dirname(staged.files[0]!.path));
  await staged.dispose();
  return name.replace(`-${process.pid}-`, `-${pid}-`);
}
/** The pid of a process that has already exited. */
const exitedPid = () => spawnSync(process.execPath, ['-e', '']).pid!;

async function leftBehind(name: string, { modified = longAgo } = {}) {
  const path = join(directory, name);
  await mkdir(path);
  await writeFile(join(path, 'attachment-1.txt'), 'left');
  await utimes(path, modified, modified);
  return path;
}

it('removes an old folder whose owner process has exited', async () => {
  const name = await folderNameFor(exitedPid());
  await leftBehind(name);
  expect(await sweepStaleCliAttachments({}, { directory })).toEqual({ removed: [join(directory, name)], failures: [] });
  expect(await readdir(directory)).toEqual([]);
});

it('keeps folders that are recent, owned by a running process, or not provably created by this code', async () => {
  const recent = await folderNameFor(exitedPid());
  await leftBehind(recent, { modified: new Date() });
  const running = await folderNameFor(process.ppid);
  await leftBehind(running);
  const own = await folderNameFor(process.pid);
  await leftBehind(own);
  const otherHost = (await folderNameFor(exitedPid())).replace(/^(jini-attachments-)[0-9a-f]{8}/, '$1ffffffff');
  await leftBehind(otherHost);
  for (const name of ['jini-attachments-Ab12cd', 'jini-attachments-mine', 'jini-other']) await leftBehind(name);

  expect(await sweepStaleCliAttachments({}, { directory })).toEqual({ removed: [], failures: [] });
  expect((await readdir(directory)).sort()).toEqual([recent, running, own, otherHost, 'jini-attachments-Ab12cd', 'jini-attachments-mine', 'jini-other'].sort());
});

it('never follows a link, whether it stands for a folder or sits inside one', async () => {
  const outside = await temporaryRoot();
  await writeFile(join(outside, 'keep.txt'), 'keep');
  await utimes(outside, longAgo, longAgo);
  const linked = await folderNameFor(exitedPid());
  await symlink(outside, join(directory, linked), 'junction');
  const holding = await folderNameFor(exitedPid() );
  const folder = await leftBehind(holding === linked ? `${holding.slice(0, -1)}0` : holding);
  await symlink(outside, join(folder, 'inner'), 'junction');
  await utimes(folder, longAgo, longAgo);

  const result = await sweepStaleCliAttachments({}, { directory });
  expect(result).toEqual({ removed: [folder], failures: [] });
  expect(await readdir(outside)).toEqual(['keep.txt']);
  expect(await readdir(directory)).toEqual([linked]);
});

it('sweeps a directory the first time this process stages into it', async () => {
  const name = await folderNameFor(exitedPid());
  await leftBehind(name);
  const staged = await stageCliAttachments({ attachments }, { directory });
  expect(await readdir(directory)).toEqual([basename(dirname(staged.files[0]!.path))]);
  await staged.dispose();
});

it('answers with nothing removed when the directory does not exist', async () => {
  expect(await sweepStaleCliAttachments({}, { directory: join(directory, 'absent') })).toMatchObject({ removed: [] });
});

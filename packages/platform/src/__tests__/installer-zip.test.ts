import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { installPinnedRelease, removeInstallLeftovers } from '../installer/index.js';

interface Member { name: string; body?: string; flags?: number; attributes?: number; localName?: string; method?: number }

function localHeader(name: Buffer, member: Member, crc: number, data: Buffer, size: number): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(member.flags ?? 0, 6);
  header.writeUInt16LE(member.method ?? 8, 8);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(size, 22);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, data]);
}

function centralHeader(name: Buffer, member: Member, crc: number, compressed: number, size: number, offset: number): Buffer {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(member.flags ?? 0, 8);
  header.writeUInt16LE(member.method ?? 8, 10);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(compressed, 20);
  header.writeUInt32LE(size, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt32LE(member.attributes ?? 0, 38);
  header.writeUInt32LE(offset, 42);
  return Buffer.concat([header, name]);
}

function zip(members: Member[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const body = Buffer.from(member.body ?? '');
    const data = (member.method ?? 8) === 8 ? deflateRawSync(body) : body;
    const local = localHeader(Buffer.from(member.localName ?? member.name), member, crc32(body), data, body.length);
    centrals.push(centralHeader(Buffer.from(member.name), member, crc32(body), data.length, body.length, offset));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const tool: Member = { name: 'release/bin/tool', body: 'tool content' };

function release(bytes: Buffer) {
  return {
    url: 'https://downloads.example.test/v1.zip', size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), root: 'release', executable: 'bin/tool',
  };
}

function options(target: string, bytes: Buffer) {
  const fetch: typeof globalThis.fetch = async () => new Response(new Uint8Array(bytes));
  return { target, signal: new AbortController().signal, limits: { entries: 10, bytes: 4096 }, fetch };
}

async function withParent(run: (parent: string, target: string) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'release-zip-test-'));
  try {
    await run(parent, join(parent, 'installed'));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

it('installs stored and deflated entries, and a release with no program', async () => {
  await withParent(async (parent, target) => {
    const bytes = zip([{ name: 'release/', method: 0 }, tool, { name: 'release/help.txt', body: 'help', method: 0 }]);
    await installPinnedRelease(release(bytes), options(target, bytes));
    expect(await readFile(join(target, 'bin/tool'), 'utf8')).toBe('tool content');
    expect(await readFile(join(target, 'help.txt'), 'utf8')).toBe('help');
    expect((await stat(join(target, 'bin/tool'))).mode & 0o777).toBe(0o755);
    await installPinnedRelease({ ...release(bytes), executable: 'help.txt', runnable: false }, options(target, bytes));
    expect((await stat(join(target, 'help.txt'))).mode & 0o777).toBe(0o644);
    expect((await stat(join(target, 'bin/tool'))).mode & 0o777).toBe(0o644);
    expect(await readdir(parent)).toEqual(['installed']);
  });
});

it.each<[string, Member[]]>([
  ['a traversal name', [tool, { name: 'release/../outside', body: 'outside' }]],
  ['a link', [tool, { name: 'release/link', body: '/etc/hosts', attributes: (0o120777 << 16) >>> 0 }]],
  ['an encrypted entry', [{ ...tool, flags: 1 }]],
  ['an oversized entry', [tool, { name: 'release/big', body: 'x'.repeat(5000) }]],
  ['a duplicate', [tool, tool]],
  ['a local header naming another file', [{ ...tool, localName: 'release/bin/else' }]],
  ['an unsupported method', [{ ...tool, method: 12 }]],
])('rejects %s before publication', async (_label, members) => {
  await withParent(async (parent, target) => {
    const bytes = zip(members);
    await expect(installPinnedRelease(release(bytes), options(target, bytes))).rejects.toMatchObject({ code: 'invalid_archive' });
    expect(await readdir(parent)).toEqual([]);
  });
});

it('reports the space an install needs', async () => {
  await withParent(async (_parent, target) => {
    const bytes = zip([tool]);
    const unpackedSize = Number.MAX_SAFE_INTEGER - bytes.length;
    await expect(installPinnedRelease({ ...release(bytes), unpackedSize }, options(target, bytes)))
      .rejects.toMatchObject({ code: 'disk_full', bytesNeeded: Number.MAX_SAFE_INTEGER });
  });
});

it('removes only abandoned work folders', async () => {
  await withParent(async (parent, target) => {
    const bytes = zip([tool]);
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const name of ['.release-old', '.download-new', 'keep']) await mkdir(join(parent, name));
    await utimes(join(parent, '.release-old'), old, old);
    await utimes(join(parent, 'keep'), old, old);
    await writeFile(join(parent, '.release-file'), 'not a folder');
    await symlink(join(parent, 'keep'), join(parent, '.release-link'));
    let during: string[] = [];
    await installPinnedRelease(release(bytes), {
      ...options(target, bytes),
      validate: async () => { during = await removeInstallLeftovers(parent, { unmarkedMinAgeMs: 60_000 }); },
    });
    expect(during).toEqual([join(parent, '.release-old')]);
    expect((await readdir(parent)).sort()).toEqual(['.download-new', '.release-file', '.release-link', 'installed', 'keep']);
  });
});

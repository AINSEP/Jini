import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BackstopRefusal } from '../backstop-refusal.js';
import { createRawFileSitePort, type BackstopFilesystem } from '../publish-backstop-file.js';

function fixture(siteDir: string) {
  return createRawFileSitePort({ siteDir, checkRawFilePath: () => null, maxBytes: 128,
    normalizeMode: ({ mode }) => mode & 0o111 ? 0o755 : 0o644 });
}

const bytes = (text: string) => Buffer.from(text, 'utf8');

it('captures a missing file, creates its parents and restores the original absence idempotently', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-create-'));
  try {
    const port = fixture(root);
    const relPath = 'new-dir/theme.css';
    const before = await port.capture({ relPath });
    expect(before).toEqual({ relPath, backupName: null, sha256: null, size: null, mode: 0o644 });
    await port.replace({ relPath, bytes: bytes('body {}'), mode: 0o644 });
    expect(fs.readFileSync(join(root, relPath), 'utf8')).toBe('body {}');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
    await port.restore({ inverse: before });
    await port.restore({ inverse: before });
    expect(await port.read({ relPath })).toBeNull();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('restores checked bytes and mode from a private backup and safely handles a repeated restore', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-restore-'));
  try {
    const port = fixture(root);
    const relPath = 'launch.sh';
    await port.replace({ relPath, bytes: bytes('original'), mode: 0o755 });
    const inverse = await port.capture({ relPath });
    expect(inverse).toMatchObject({ relPath, size: 8, mode: 0o755, sha256: createHash('sha256').update('original').digest('hex') });
    if (inverse.backupName === null) throw new Error('expected a backup for the existing file');
    expect(fs.statSync(join(root, '.publish-previous')).mode & 0o777).toBe(0o700);
    expect(fs.readFileSync(join(root, '.publish-previous', inverse.backupName), 'utf8')).toBe('original');
    await port.replace({ relPath, bytes: bytes('updated'), mode: 0o644 });
    await port.restore({ inverse });
    expect(fs.readFileSync(join(root, relPath), 'utf8')).toBe('original');
    expect(fs.statSync(join(root, relPath)).mode & 0o777).toBe(0o755);
    expect(fs.readdirSync(join(root, '.publish-previous'))).toEqual([]);
    await port.restore({ inverse });
    expect(fs.readFileSync(join(root, relPath), 'utf8')).toBe('original');
    await port.replace({ relPath, bytes: bytes('other'), mode: 0o644 });
    await expect(port.restore({ inverse })).rejects.toThrow(new BackstopRefusal({ message: 'The saved undo file is missing.' }));
    expect(fs.readFileSync(join(root, relPath), 'utf8')).toBe('other');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('leaves live bytes intact if the saved undo file has been changed', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-checksum-'));
  try {
    const port = fixture(root);
    const relPath = 'notes.txt';
    await port.replace({ relPath, bytes: bytes('before'), mode: 0o644 });
    const inverse = await port.capture({ relPath });
    if (inverse.backupName === null) throw new Error('expected an undo file');
    fs.writeFileSync(join(root, '.publish-previous', inverse.backupName), 'edited');
    await port.replace({ relPath, bytes: bytes('live'), mode: 0o644 });
    await expect(port.restore({ inverse })).rejects.toThrow(new BackstopRefusal({ message: 'The saved undo file failed its checksum check.' }));
    expect(fs.readFileSync(join(root, relPath), 'utf8')).toBe('live');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('refuses non-file targets and symlink components before reading or replacing them', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-path-'));
  try {
    const port = fixture(root);
    fs.mkdirSync(join(root, 'assets'));
    fs.writeFileSync(join(root, 'assets', 'theme.css'), 'original');
    fs.symlinkSync(join(root, 'assets'), join(root, 'linked'));
    expect(await port.check({ relPath: 'assets' })).toBe('Choose a regular file inside the site folder.');
    const linkMessage = 'Links are never sent; choose a regular file inside the site folder.';
    expect(await port.check({ relPath: 'linked/theme.css' })).toBe(linkMessage);
    await expect(port.replace({ relPath: 'linked/theme.css', bytes: bytes('change'), mode: 0o644 }))
      .rejects.toThrow(new BackstopRefusal({ message: linkMessage }));
    expect(fs.readFileSync(join(root, 'assets', 'theme.css'), 'utf8')).toBe('original');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function withSite({ run }: { run: (root: string) => Promise<void> }): Promise<void> {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-gap-'));
  try { await run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function injectedPort({ root, filesystem = fs, maxBytes = 128, checkRawFilePath = () => null }: {
  root: string; filesystem?: BackstopFilesystem; maxBytes?: number;
  checkRawFilePath?: Parameters<typeof createRawFileSitePort>[0]['checkRawFilePath'];
}) {
  // Stat/read recorders below retain Node's overload contract at injection; calls use ordinary Stats and Buffers.
  return createRawFileSitePort({ siteDir: root, checkRawFilePath, maxBytes,
    normalizeMode: ({ mode }) => mode & 0o111 ? 0o755 : 0o644 }, { filesystem });
}

async function expectRefusal({ operation, message }: { operation: Promise<unknown>; message: string }): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(BackstopRefusal);
  await expect(operation).rejects.toMatchObject({ message });
}

it('returns host path refusals before inspecting disk', async () => {
  const checkRawFilePath = vi.fn(() => 'Host forbids this file.');
  const lstatSync = vi.fn(fs.lstatSync).mockImplementation(() => { throw new Error('disk must not be inspected'); });
  const port = injectedPort({ root: '/unused/site', filesystem: { ...fs, lstatSync: lstatSync as typeof fs.lstatSync }, checkRawFilePath });
  expect(await port.check({ relPath: 'secrets.json' })).toBe('Host forbids this file.');
  await expectRefusal({ operation: port.read({ relPath: 'secrets.json' }), message: 'Host forbids this file.' });
  expect(checkRawFilePath.mock.calls).toEqual([[{ relPath: 'secrets.json' }], [{ relPath: 'secrets.json' }]]);
  expect(lstatSync).not.toHaveBeenCalled();
});

it('refuses missing, file and linked site roots with distinct safe messages', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'file'), 'untouched');
    fs.symlinkSync(root, join(root, 'link'));
    expect(await fixture(join(root, 'absent')).check({ relPath: 'theme.css' })).toBe('The site folder is unavailable.');
    for (const name of ['file', 'link']) {
      expect(await fixture(join(root, name)).check({ relPath: 'theme.css' })).toBe('The site folder must be a real directory, never a link.');
    }
    expect(fs.readFileSync(join(root, 'file'), 'utf8')).toBe('untouched');
  } });
});

it.each([Object.assign(new Error('denied'), { code: 'EACCES' }), 'opaque failure', null])(
  'reports unsafe inspection for non-missing component errors (%j)', async error => {
    await withSite({ run: async root => {
      const lstatSync = vi.fn(fs.lstatSync).mockReturnValueOnce(fs.lstatSync(root)).mockImplementationOnce(() => { throw error; });
      expect(await injectedPort({ root, filesystem: { ...fs, lstatSync: lstatSync as typeof fs.lstatSync } }).check({ relPath: 'theme.css' })).toBe('This file cannot be inspected safely.');
      expect(lstatSync.mock.calls).toEqual([[root], [join(root, 'theme.css')]]);
    } });
  },
);

it('refuses a regular file used as an intermediate directory', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'assets'), 'regular file');
    expect(await fixture(root).check({ relPath: 'assets/theme.css' })).toBe('Choose a regular file inside the site folder.');
    expect(fs.readFileSync(join(root, 'assets'), 'utf8')).toBe('regular file');
  } });
});

it('propagates a non-missing open failure instead of reporting an absent file', async () => {
  await withSite({ run: async root => {
    const error = Object.assign(new Error('open denied'), { code: 'EACCES' });
    const openSync = vi.fn(fs.openSync).mockImplementationOnce(() => { throw error; });
    const closeSync = vi.fn(fs.closeSync);
    const port = injectedPort({ root, filesystem: { ...fs, openSync, closeSync } });
    await expect(port.read({ relPath: 'theme.css' })).rejects.toBe(error);
    expect(openSync.mock.calls).toEqual([[join(root, 'theme.css'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW]]);
    expect(closeSync).not.toHaveBeenCalled();
  } });
});

it('closes the descriptor when refusing a stored file over the size cap', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), bytes('x'.repeat(129)));
    const openSync = vi.fn(fs.openSync);
    const closeSync = vi.fn(fs.closeSync);
    const readFileSync = vi.fn(fs.readFileSync);
    const port = injectedPort({ root, filesystem: { ...fs, openSync, closeSync, readFileSync: readFileSync as typeof fs.readFileSync } });
    await expectRefusal({ operation: port.read({ relPath: 'theme.css' }), message: 'Choose files totaling at most 50 MB per send.' });
    expect(readFileSync).not.toHaveBeenCalled();
    expect(openSync).toHaveBeenCalledTimes(1);
    expect(closeSync.mock.calls).toEqual([[openSync.mock.results[0]!.value]]);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('x'.repeat(129));
  } });
});

it.each([127, 128, 129])('enforces the replacement byte cap at %s bytes without losing prior content', async size => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const port = fixture(root);
    const replacement = bytes('x'.repeat(size));
    if (size > 128) {
      await expectRefusal({ operation: port.replace({ relPath: 'theme.css', bytes: replacement, mode: 0o644 }), message: 'Choose files totaling at most 50 MB per send.' });
      expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('before');
      expect(fs.existsSync(join(root, '.publish-staging'))).toBe(false);
    } else {
      await port.replace({ relPath: 'theme.css', bytes: replacement, mode: 0o644 });
      expect(fs.readFileSync(join(root, 'theme.css'))).toEqual(replacement);
      expect((await port.read({ relPath: 'theme.css' }))?.bytes).toEqual(replacement);
    }
  } });
});

it.each(['.publish-staging', '.publish-previous'] as const)('refuses an unsafe %s directory without changing the live file', async name => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    fs.writeFileSync(join(root, name), 'blocker');
    const port = fixture(root);
    const operation = name === '.publish-staging'
      ? port.replace({ relPath: 'theme.css', bytes: bytes('after'), mode: 0o644 }) : port.capture({ relPath: 'theme.css' });
    await expectRefusal({ operation, message: 'The publish staging folder is not a safe directory.' });
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('before');
    expect(fs.readFileSync(join(root, name), 'utf8')).toBe('blocker');
  } });
});

it('replaces inside existing parent directories and preserves their other files', async () => {
  await withSite({ run: async root => {
    fs.mkdirSync(join(root, 'assets'));
    fs.writeFileSync(join(root, 'assets', 'sibling.css'), 'sibling');
    const port = fixture(root);
    await port.replace({ relPath: 'assets/theme.css', bytes: bytes('first'), mode: 0o644 });
    await port.replace({ relPath: 'assets/theme.css', bytes: bytes('second'), mode: 0o644 });
    expect(fs.readFileSync(join(root, 'assets', 'theme.css'), 'utf8')).toBe('second');
    expect(fs.readFileSync(join(root, 'assets', 'sibling.css'), 'utf8')).toBe('sibling');
    expect(fs.statSync(join(root, '.publish-staging')).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } });
});

it('refuses a parent that becomes a non-directory after initial validation and cleans staging', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'blocker'), 'keep');
    let parentChecks = 0;
    // Model the race at the filesystem port: the parent is absent at validation and unsafe at creation.
    const lstatSync = vi.fn(fs.lstatSync).mockImplementation(file => {
      if (String(file) === join(root, 'assets')) {
        parentChecks += 1;
        if (parentChecks === 1) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
        return fs.lstatSync(join(root, 'blocker'));
      }
      return fs.lstatSync(file);
    });
    const port = injectedPort({ root, filesystem: { ...fs, lstatSync: lstatSync as typeof fs.lstatSync } });
    await expectRefusal({ operation: port.replace({ relPath: 'assets/theme.css', bytes: bytes('after'), mode: 0o644 }),
      message: 'Links are never sent; choose a regular file inside the site folder.' });
    expect(parentChecks).toBe(2);
    expect(fs.existsSync(join(root, 'assets'))).toBe(false);
    expect(fs.readFileSync(join(root, 'blocker'), 'utf8')).toBe('keep');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } });
});

it('refuses corrupted staged bytes and removes the staged file before returning', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const readFileSync = vi.fn(fs.readFileSync).mockImplementation(file => {
      if (!String(file).startsWith(join(root, '.publish-staging') + '/')) throw new Error('unexpected checksum read');
      return bytes('corrupted');
    });
    await expectRefusal({ operation: injectedPort({ root, filesystem: { ...fs, readFileSync: readFileSync as typeof fs.readFileSync } })
      .replace({ relPath: 'theme.css', bytes: bytes('after'), mode: 0o644 }), message: 'The staged file failed its checksum check.' });
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('before');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } });
});

it('preserves a staging write failure when cleanup finds no staged file', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const error = Object.assign(new Error('write denied'), { code: 'EACCES' });
    const writeFileSync = vi.fn(fs.writeFileSync).mockImplementationOnce(() => { throw error; });
    await expect(injectedPort({ root, filesystem: { ...fs, writeFileSync } }).replace({ relPath: 'theme.css', bytes: bytes('after'), mode: 0o644 })).rejects.toBe(error);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('before');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } });
});

it('propagates a non-missing staging cleanup failure after the replacement is committed', async () => {
  await withSite({ run: async root => {
    const error = Object.assign(new Error('cleanup denied'), { code: 'EACCES' });
    const unlinkSync = vi.fn(fs.unlinkSync).mockImplementationOnce(() => { throw error; });
    await expect(injectedPort({ root, filesystem: { ...fs, unlinkSync } }).replace({ relPath: 'theme.css', bytes: bytes('after'), mode: 0o644 })).rejects.toBe(error);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('after');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
    expect(unlinkSync).toHaveBeenCalledTimes(1);
  } });
});

it('refuses unsafe backup addresses before opening a backup or changing live bytes', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'live');
    const openSync = vi.fn(fs.openSync);
    await expectRefusal({ operation: injectedPort({ root, filesystem: { ...fs, openSync } }).restore({ inverse: {
      relPath: 'theme.css', backupName: '../outside', sha256: 'unused', size: 4, mode: 0o644,
    } }), message: 'The saved undo file has an unsafe address.' });
    expect(openSync).not.toHaveBeenCalled();
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('live');
  } });
});

it('refuses a missing backup when the original target is also absent', async () => {
  await withSite({ run: async root => {
    await expectRefusal({ operation: fixture(root).restore({ inverse: { relPath: 'theme.css', backupName: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      sha256: createHash('sha256').update('before').digest('hex'), size: 6, mode: 0o644 } }), message: 'The saved undo file is missing.' });
    expect(fs.existsSync(join(root, 'theme.css'))).toBe(false);
    expect(fs.readdirSync(join(root, '.publish-previous'))).toEqual([]);
  } });
});

it('propagates a backup open error instead of treating it as a missing undo', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const inverse = await fixture(root).capture({ relPath: 'theme.css' });
    if (inverse.backupName === null) throw new Error('expected saved bytes');
    fs.writeFileSync(join(root, 'theme.css'), 'live');
    const error = Object.assign(new Error('backup denied'), { code: 'EACCES' });
    const openSync = vi.fn(fs.openSync).mockImplementationOnce(() => { throw error; });
    const closeSync = vi.fn(fs.closeSync);
    await expect(injectedPort({ root, filesystem: { ...fs, openSync, closeSync } }).restore({ inverse })).rejects.toBe(error);
    expect(openSync.mock.calls).toEqual([[join(root, '.publish-previous', inverse.backupName), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW]]);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('live');
    expect(closeSync).not.toHaveBeenCalled();
    expect(fs.readdirSync(join(root, '.publish-previous'))).toEqual([inverse.backupName]);
  } });
});

it('closes an opened backup when reading its bytes fails', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const inverse = await fixture(root).capture({ relPath: 'theme.css' });
    if (inverse.backupName === null) throw new Error('expected saved bytes');
    fs.writeFileSync(join(root, 'theme.css'), 'live');
    const error = new Error('backup read failed');
    const openSync = vi.fn(fs.openSync);
    const closeSync = vi.fn(fs.closeSync);
    const readFileSync = vi.fn(fs.readFileSync).mockImplementationOnce(() => { throw error; });
    await expect(injectedPort({ root, filesystem: { ...fs, openSync, closeSync, readFileSync: readFileSync as typeof fs.readFileSync } }).restore({ inverse })).rejects.toBe(error);
    expect(openSync).toHaveBeenCalledTimes(1);
    expect(openSync.mock.calls).toEqual([[join(root, '.publish-previous', inverse.backupName), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW]]);
    expect(readFileSync.mock.calls).toEqual([[openSync.mock.results[0]!.value]]);
    expect(closeSync.mock.calls).toEqual([[openSync.mock.results[0]!.value]]);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('live');
    expect(fs.readdirSync(join(root, '.publish-previous'))).toEqual([inverse.backupName]);
  } });
});

it('propagates failure to remove a newly created file during undo', async () => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'created');
    const error = Object.assign(new Error('unlink denied'), { code: 'EACCES' });
    const unlinkSync = vi.fn(fs.unlinkSync).mockImplementationOnce(() => { throw error; });
    await expect(injectedPort({ root, filesystem: { ...fs, unlinkSync } }).restore({ inverse: {
      relPath: 'theme.css', backupName: null, sha256: null, size: null, mode: 0o644,
    } })).rejects.toBe(error);
    expect(unlinkSync.mock.calls).toEqual([[join(root, 'theme.css')]]);
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('created');
  } });
});

it.each(['ENOENT', 'EACCES'])('handles %s when reclaiming a restored backup without losing restored bytes', async code => {
  await withSite({ run: async root => {
    fs.writeFileSync(join(root, 'theme.css'), 'before');
    const inverse = await fixture(root).capture({ relPath: 'theme.css' });
    fs.writeFileSync(join(root, 'theme.css'), 'live');
    const error = Object.assign(new Error('backup cleanup failed'), { code });
    const unlinkSync = vi.fn(fs.unlinkSync).mockImplementation(file => {
      if (String(file).startsWith(join(root, '.publish-previous') + '/')) {
        if (code === 'ENOENT') fs.unlinkSync(file);
        throw error;
      }
      fs.unlinkSync(file);
    });
    const operation = injectedPort({ root, filesystem: { ...fs, unlinkSync } }).restore({ inverse });
    if (code === 'EACCES') await expect(operation).rejects.toBe(error);
    else await operation;
    expect(fs.readFileSync(join(root, 'theme.css'), 'utf8')).toBe('before');
    expect(fs.readdirSync(join(root, '.publish-previous'))).toEqual(code === 'ENOENT' ? [] : [inverse.backupName]);
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } });
});

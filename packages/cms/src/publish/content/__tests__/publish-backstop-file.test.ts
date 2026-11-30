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

it.each(['ENOENT', 'EACCES'])('reports a root inspection failure safely (%s)', async code => {
  const port = createRawFileSitePort({ siteDir: '/site', checkRawFilePath: () => null, maxBytes: 128,
    normalizeMode: ({ mode }) => mode }, { filesystem: { ...fs,
    lstatSync: () => { throw Object.assign(new Error('private driver detail'), { code }); },
  } });
  expect(await port.check({ relPath: 'a.txt' })).toBe(code === 'ENOENT'
    ? 'The site folder is unavailable.' : 'This file cannot be inspected safely.');
});

it('turns an unexpected component inspection failure into a safe refusal', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-inspect-'));
  try {
    const rootStat = fs.lstatSync(root);
    const filesystem: BackstopFilesystem = { ...fs };
    vi.spyOn(filesystem, 'lstatSync').mockReturnValueOnce(rootStat).mockImplementation(() => { throw new Error('driver failed'); });
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: ({ mode }) => mode }, { filesystem });
    expect(await port.check({ relPath: 'a.txt' })).toBe('This file cannot be inspected safely.');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('propagates file-open failures rather than reporting an inaccessible file as absent', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-open-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'original');
    const fault = Object.assign(new Error('access denied'), { code: 'EACCES' });
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: ({ mode }) => mode }, {
      filesystem: { ...fs, openSync: () => { throw fault; } },
    });
    await expect(port.read({ relPath: 'a.txt' })).rejects.toBe(fault);
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('original');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('propagates undo-backup open failures without replacing live bytes', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-undo-open-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'original');
    const inverse = await fixture(root).capture({ relPath: 'a.txt' });
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    const fault = Object.assign(new Error('backup unreadable'), { code: 'EACCES' });
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: ({ mode }) => mode }, {
      filesystem: { ...fs, openSync: () => { throw fault; } },
    });
    await expect(port.restore({ inverse })).rejects.toBe(fault);
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('refuses an unsafe undo address before looking outside the backup folder', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-undo-address-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    await expect(fixture(root).restore({ inverse: { relPath: 'a.txt', backupName: '../outside', sha256: 'x', size: 1, mode: 0o644 } }))
      .rejects.toThrow('The saved undo file has an unsafe address.');
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('refuses an oversized replacement before creating staging or altering the destination', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-size-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    await expect(fixture(root).replace({ relPath: 'a.txt', bytes: Buffer.alloc(129), mode: 0o644 }))
      .rejects.toThrow('Choose files totaling at most 50 MB per send.');
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
    expect(fs.readdirSync(root)).toEqual(['a.txt']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('rejects corrupt staging bytes and reclaims the temporary file without changing live', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-stage-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: () => 0o644 }, {
      filesystem: { ...fs, writeFileSync: (file, _data, options) => fs.writeFileSync(file, 'corrupted', options) },
    });
    await expect(port.replace({ relPath: 'a.txt', bytes: bytes('new'), mode: 0o644 }))
      .rejects.toThrow('The staged file failed its checksum check.');
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('refuses a non-directory site and a regular file used as a parent component', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-directory-'));
  try {
    fs.writeFileSync(join(root, 'plain'), 'keep');
    expect(await fixture(join(root, 'plain')).check({ relPath: 'a.txt' })).toBe('The site folder must be a real directory, never a link.');
    expect(await fixture(root).check({ relPath: 'plain/a.txt' })).toBe('Choose a regular file inside the site folder.');
    expect(fs.readFileSync(join(root, 'plain'), 'utf8')).toBe('keep');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('returns the host path refusal before attempting filesystem inspection', async () => {
  const filesystem: BackstopFilesystem = { ...fs };
  const lstatSync = vi.spyOn(filesystem, 'lstatSync').mockImplementation(() => { throw new Error('must not inspect denied paths'); });
  const port = createRawFileSitePort({ siteDir: '/site', checkRawFilePath: () => 'This path is private.', maxBytes: 128, normalizeMode: () => 0o644 }, {
    filesystem,
  });
  expect(await port.check({ relPath: '.private' })).toBe('This path is private.');
  expect(lstatSync).not.toHaveBeenCalled();
});

it.each(['.publish-staging', '.publish-previous'] as const)('refuses an unsafe private directory %s', async name => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-private-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    fs.writeFileSync(join(root, name), 'keep');
    const port = fixture(root);
    const operation = name === '.publish-staging' ? port.replace({ relPath: 'a.txt', bytes: bytes('new'), mode: 0o644 }) : port.capture({ relPath: 'a.txt' });
    await expect(operation).rejects.toThrow('The publish staging folder is not a safe directory.');
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
    expect(fs.readFileSync(join(root, name), 'utf8')).toBe('keep');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('refuses a parent that becomes a regular file after staging without leaving a staged copy', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-parent-race-'));
  try {
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: () => 0o644 }, {
      filesystem: { ...fs, writeFileSync: (file, data, options) => {
        fs.writeFileSync(file, data, options);
        fs.writeFileSync(join(root, 'new-parent'), 'concurrent file');
      } },
    });
    await expect(port.replace({ relPath: 'new-parent/a.txt', bytes: bytes('new'), mode: 0o644 }))
      .rejects.toThrow('Links are never sent; choose a regular file inside the site folder.');
    expect(fs.readFileSync(join(root, 'new-parent'), 'utf8')).toBe('concurrent file');
    expect(fs.readdirSync(join(root, '.publish-staging'))).toEqual([]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('propagates failure to remove a newly created file during undo', async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'cms-backstop-unlink-'));
  try {
    fs.writeFileSync(join(root, 'a.txt'), 'live');
    const fault = Object.assign(new Error('unlink denied'), { code: 'EACCES' });
    const port = createRawFileSitePort({ siteDir: root, checkRawFilePath: () => null, maxBytes: 128, normalizeMode: () => 0o644 }, {
      filesystem: { ...fs, unlinkSync: () => { throw fault; } },
    });
    await expect(port.restore({ inverse: { relPath: 'a.txt', backupName: null, sha256: null, size: null, mode: 0o644 } })).rejects.toBe(fault);
    expect(fs.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('live');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

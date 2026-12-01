import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { nodePayloadFs } from './node-payload.fixture.js';

it('moves payload bytes to the requested path and distinguishes symbolic links from directories', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-ports-'));
  try {
    const from = path.join(directory, 'upload.zip');
    const to = path.join(directory, 'claimed.zip');
    const link = path.join(directory, 'pointer');
    fs.writeFileSync(from, 'archive bytes');
    fs.symlinkSync(directory, link);
    const ports = nodePayloadFs({});
    expect(ports.kind({ file: from })).toBe('file');
    expect(ports.kind({ file: directory })).toBe('directory');
    expect(ports.kind({ file: link })).toBe('other');
    ports.rename({ from, to });
    expect(ports.kind({ file: from })).toBe('missing');
    expect(ports.kind({ file: to })).toBe('file');
    expect(fs.readFileSync(to, 'utf8')).toBe('archive bytes');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

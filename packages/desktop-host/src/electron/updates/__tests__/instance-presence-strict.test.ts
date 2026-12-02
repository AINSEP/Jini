import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readPresenceStrict } from '../instance-presence-strict.js';
import type { PresenceFilesystemPort } from '../instance-presence.js';

const failures = [
  { label: 'undefined', error: undefined },
  { label: 'null', error: null },
  { label: 'an Error without a code', error: new Error('filesystem unavailable') },
  { label: 'a thrown string', error: 'filesystem unavailable' },
  { label: 'a null error code', error: { code: null } },
];

describe('strict presence reads fail closed for filesystem failures without error codes', () => {
  it.each(failures)('reports an unknown directory when readdir throws $label', ({ error }) => {
    const directory = '/profile/presence';
    const fs = {
      readdirSync: vi.fn((_input: { path: string }): string[] => { throw error; }),
      readFileSync: vi.fn((_input: { path: string; encoding: 'utf8' }): string => 'unused'),
    } satisfies Pick<PresenceFilesystemPort, 'readdirSync' | 'readFileSync'>;
    const liveness = vi.fn((_input: { pid: number }) => true);

    expect(readPresenceStrict({ directory, fs, liveness })).toEqual({
      state: 'unknown', reason: 'presence directory unreadable (error)',
    });
    expect(fs.readdirSync.mock.calls).toEqual([[{ path: directory }]]);
    expect(fs.readFileSync.mock.calls).toEqual([]);
    expect(liveness.mock.calls).toEqual([]);
  });

  it.each(failures)('reports an unknown record when readFile throws $label', ({ error }) => {
    const directory = '/profile/presence';
    const fs = {
      readdirSync: vi.fn((_input: { path: string }) => ['37.json']),
      readFileSync: vi.fn((_input: { path: string; encoding: 'utf8' }): string => { throw error; }),
    } satisfies Pick<PresenceFilesystemPort, 'readdirSync' | 'readFileSync'>;
    const liveness = vi.fn((_input: { pid: number }) => true);

    expect(readPresenceStrict({ directory, fs, liveness })).toEqual({
      state: 'unknown', reason: 'presence record 37.json unreadable',
    });
    expect(fs.readdirSync.mock.calls).toEqual([[{ path: directory }]]);
    expect(fs.readFileSync.mock.calls).toEqual([[{ path: path.join(directory, '37.json'), encoding: 'utf8' }]]);
    expect(liveness.mock.calls).toEqual([]);
  });

  it('continues to live siblings when a listed record vanishes with ENOENT', () => {
    const directory = '/profile/presence';
    const sibling = { pid: 82, startedAt: 36, heartbeatAt: 99 };
    const fs = {
      readdirSync: vi.fn((_input: { path: string }) => ['37.json', '82.json']),
      readFileSync: vi.fn(({ path: target }: { path: string; encoding: 'utf8' }): string => {
        if (target === path.join(directory, '37.json')) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        if (target === path.join(directory, '82.json')) return JSON.stringify(sibling);
        throw new Error(`unexpected read: ${target}`);
      }),
    } satisfies Pick<PresenceFilesystemPort, 'readdirSync' | 'readFileSync'>;
    const liveness = vi.fn(({ pid }: { pid: number }) => pid === 82);

    expect(readPresenceStrict({ directory, fs, liveness })).toEqual({ state: 'ok', value: [sibling] });
    expect(fs.readdirSync.mock.calls).toEqual([[{ path: directory }]]);
    expect(fs.readFileSync.mock.calls).toEqual([
      [{ path: path.join(directory, '37.json'), encoding: 'utf8' }],
      [{ path: path.join(directory, '82.json'), encoding: 'utf8' }],
    ]);
    expect(liveness.mock.calls).toEqual([[{ pid: 82 }]]);
  });
});

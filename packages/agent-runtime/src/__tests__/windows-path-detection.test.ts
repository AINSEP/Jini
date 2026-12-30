import { expect, it, vi } from 'vitest';
import { agentSearchDirs } from '../executables.js';

vi.mock('node:path', async importOriginal => {
  const paths = await importOriginal<typeof import('node:path')>();
  return { ...paths, default: paths.win32, delimiter: paths.win32.delimiter };
});

it('includes quoted Windows Path entries in normal agent detection', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const env = { Path: 'C:\\Tools;"D:\\More Tools";relative;C:\\Tools' };
    expect(agentSearchDirs({}, { env }).slice(0, 2)).toEqual(['C:\\Tools', 'D:\\More Tools']);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

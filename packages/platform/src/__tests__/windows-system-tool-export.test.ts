import { expect, it } from 'vitest';
import { windowsSystemTool } from '../index.js';

it('is reachable from the public entry point', () => {
  expect(windowsSystemTool({ relativePath: ['reg.exe'] }, { env: { SystemRoot: 'D:\\Windows' } })).toBe('D:\\Windows\\System32\\reg.exe');
});

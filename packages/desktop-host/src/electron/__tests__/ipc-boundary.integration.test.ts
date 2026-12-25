import { runDesktopIpc } from '../../core/ipc-boundary.js';
import { expect, it } from 'vitest';
import { registerPreferenceIpc } from '../preferences/ipc.js';

it('keeps preference results and refusals intact and carries the store incident in the invoke message', async () => {
  const handlers = new Map<string, (event: { sender: string }, value?: unknown) => number>();
  const incidents: unknown[] = [];
  const failure = new Error('/private/preferences');
  let stored = 2;
  registerPreferenceIpc({
    ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler); } },
    channels: { read: 'read', write: 'write' },
    allowed: ({ sender }) => sender === 'trusted', untrustedError: 'Untrusted sender',
    parse: ({ value }) => { if (typeof value !== 'number') throw new TypeError('Expected a number'); return value; },
    read: () => stored,
    write: ({ value }) => { if (value < 0) throw failure; stored = value; return value; },
  }, { reporter: { record: ({ error }) => { incidents.push(error); return { errorId: 'ERR-0001-0002-0003-0004' }; } } });
  const write = handlers.get('write')!;
  const trusted = { sender: 'trusted' };
  expect(handlers.get('read')!(trusted)).toBe(2);
  expect(write(trusted, 3)).toBe(3);
  expect(() => write({ sender: 'stranger' }, -1)).toThrow('Untrusted sender');
  expect(() => write(trusted, 'wrong')).toThrow('Expected a number');
  expect(incidents).toEqual([]);
  // Electron's invoke rejection keeps the handler's message, even though custom fields do not cross.
  const invoke = async (): Promise<number> => {
    try { return write(trusted, -1); } catch (error) {
      throw new Error(`Error invoking remote method 'write': ${error}`);
    }
  };
  await expect(invoke()).rejects.toThrow("Error invoking remote method 'write': Error: The preference could not be saved. Try changing it again. (error ERR-0001-0002-0003-0004)");
  expect(incidents).toEqual([failure]);
  expect(handlers.get('read')!(trusted)).toBe(3);
});


it('uses the host-approved refusal copy for a rejected invoke', async () => {
  const refusal = new Error('Private diagnostic');
  const record = () => { throw new Error('Refusals must not be recorded as incidents'); };
  const promise = runDesktopIpc({
    step: 'Save preference', message: 'Could not save the preference.',
    work: async () => { throw refusal; },
  }, { reporter: { record, describe: ({ error }) => {
    expect(error).toBe(refusal);
    return { kind: 'refusal', status: 409, error: { code: 'CONFLICT', message: 'The preference changed. Reload and retry.' } };
  } } });
  await expect(promise).rejects.toThrow(/^\[CONFLICT\] The preference changed\. Reload and retry\.$/);
});

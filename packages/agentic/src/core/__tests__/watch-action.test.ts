import { expect, it, vi } from 'vitest';
import { runWatchedAction, type WatchBinding } from '../watch-action.js';

const input = { id: 'post-1', expectedDraftRevision: 'draft-1', action: 'restore' };
const handle = 'post-autosave-restore';

function fixture() {
  const submit = vi.fn();
  const readInput = vi.fn((): typeof input | null => ({ ...input }));
  const target = { identity: {}, submit, readInput };
  const resolveSubmit = vi.fn(() => target);
  const prepare = vi.fn(async (): Promise<'ready' | 'stale' | 'review'> => 'ready');
  const binding = { submitHandle: handle, resolveSubmit, prepare } satisfies WatchBinding;
  const controller = new AbortController();
  const run = () => runWatchedAction({ binding, input, signal: controller.signal });
  return { run, controller, prepare, resolveSubmit, target, submit, readInput };
}

it('waits for preparation and submits the same serialized input once', async () => {
  const f = fixture();
  f.prepare.mockImplementationOnce(async () => {
    expect(f.submit).not.toHaveBeenCalled();
    return 'ready';
  });
  await expect(f.run()).resolves.toBe('submitted');
  expect(f.resolveSubmit).toHaveBeenCalledWith({ handle });
  expect(f.submit).toHaveBeenCalledTimes(1);
});

it('stops before submit if interrupted or if the identified control was replaced', async () => {
  const interrupted = fixture();
  interrupted.prepare.mockImplementationOnce(async () => { interrupted.controller.abort(); return 'ready'; });
  await expect(interrupted.run()).resolves.toBe('interrupted');
  expect(interrupted.submit).not.toHaveBeenCalled();

  const stale = fixture();
  stale.resolveSubmit.mockReturnValueOnce(stale.target).mockReturnValueOnce({ ...stale.target, identity: {} });
  await expect(stale.run()).resolves.toBe('stale');
  expect(stale.submit).not.toHaveBeenCalled();
});

it('sends a dirty editor to human review and rejects changed serialized input', async () => {
  const dirty = fixture();
  dirty.prepare.mockResolvedValueOnce('review');
  await expect(dirty.run()).resolves.toBe('review');
  expect(dirty.submit).not.toHaveBeenCalled();

  const changed = fixture();
  changed.readInput.mockReturnValueOnce(input).mockReturnValueOnce({ ...input, expectedDraftRevision: 'draft-2' });
  await expect(changed.run()).resolves.toBe('stale');
  expect(changed.submit).not.toHaveBeenCalled();
});

it('reports interruption while preparation is still pending without a later submit', async () => {
  const f = fixture();
  let finish!: (value: 'ready') => void;
  f.prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const result = f.run();
  f.controller.abort();
  await expect(result).resolves.toBe('interrupted');
  finish('ready');
  expect(f.submit).not.toHaveBeenCalled();
});

it('reports unknown outcome when activation throws after reaching the handler', async () => {
  const f = fixture();
  f.submit.mockImplementationOnce(() => { throw new Error('activation failed'); });
  await expect(f.run()).resolves.toBe('outcome-unknown');
  expect(f.submit).toHaveBeenCalledTimes(1);
});

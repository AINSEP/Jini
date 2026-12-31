// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReplyContext, ReplyScreen } from '../ReplyScreen.js';
import { createScreenRegistry, dispatchScreenAction } from '../../screens.js';

afterEach(cleanup);
const block = { kind: 'screen', id: 'sample', version: '1', slot: 0, offset: 18, closed: true, source: 'demo' } as const;

it('names an uninstalled version', () => {
  render(<ReplyScreen block={block} streaming={false} />);
  expect(screen.getByText(/sample@1 is not installed/)).toBeTruthy();
});

it('isolates a crash and reports a truncated reply', async () => {
  const onError = vi.fn();
  const load = vi.fn(async () => ({ ...block, instructions: '', Screen() { throw new Error('broken'); } }));
  const registry = createScreenRegistry({ entries: [{ ...block, load }] });
  expect(load).not.toHaveBeenCalled();
  const host = { colorScheme: 'light' as const, theme: {}, resolveImage: () => null };
  render(<ReplyContext.Provider value={{ registry, host, onError, send: vi.fn(), openLink: vi.fn() }}>
    <ReplyScreen block={block} streaming={false} />
    <ReplyScreen block={{ ...block, closed: false }} streaming={false} />
  </ReplyContext.Provider>);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onError).toHaveBeenCalledWith({ error: { code: 'cut_off' } });
  expect(onError).toHaveBeenCalledWith({ error: { code: 'crashed' } });
  expect(load).toHaveBeenCalledTimes(1);
});

it('passes only web links and submits values as ordinary text', () => {
  const send = vi.fn();
  const openLink = vi.fn();
  for (const url of ['data:,text', 'file:///example', '//example.org', 'https://example.org']) {
    dispatchScreenAction({ action: { type: 'open_link', url }, send, openLink });
  }
  expect(openLink.mock.calls).toEqual([['https://example.org/']]);
  dispatchScreenAction({ action: { type: 'send_to_assistant', message: 'Save',
    values: { fullName: 'Ana', n: 2, extras: { giftWrap: true, express: false }, note: '' } }, send, openLink });
  expect(send).toHaveBeenCalledWith('Save\nFull name: Ana\nN: 2\nExtras: Gift wrap');
});

it('places a saved version outside chat and leaves removal to its host', async () => {
  const { SavedScreen } = await import('../ReplyScreen.js');
  const load = vi.fn(async () => ({ ...block, instructions: '', Screen: ({ source }: { source: string }) => <span>{source}</span> }));
  const registry = createScreenRegistry({ entries: [{ ...block, version: '2', load: vi.fn() }, { ...block, load }] });
  const remove = vi.fn();
  const screens = { registry, host: { colorScheme: 'light' as const, theme: {} }, send: vi.fn(), openLink: vi.fn() };
  const saved = { id: block.id, version: block.version, source: block.source, screens };
  const { rerender } = render(<SavedScreen {...saved} />);
  expect(await screen.findByText('demo')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<SavedScreen {...saved} removeAction={<button onClick={remove}>Remove</button>} />);
  screen.getByRole('button').click();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
});

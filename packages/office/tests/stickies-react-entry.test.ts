import { expect, it, vi } from 'vitest';

const dom = vi.hoisted(() => ({ loads: 0, render: vi.fn(), unmount: vi.fn(), createRoot: vi.fn() }));
vi.mock('react-dom/client', () => {
  dom.loads += 1;
  dom.createRoot.mockImplementation(() => ({ render: dom.render, unmount: dom.unmount }));
  return { createRoot: dom.createRoot };
});

it('loads react-dom on the first mount, not on import', async () => {
  const { mountStickies } = await import('../src/stickies/react/index.js');
  expect(dom.loads).toBe(0);
  const unmount = mountStickies({ root: {} as HTMLElement, mode: 'board', ui: {} as never });
  await vi.waitFor(() => expect(dom.render).toHaveBeenCalledOnce());
  unmount();
  expect(dom.unmount).toHaveBeenCalledOnce();
});

it('says why in the root when it cannot start, and tells the host', async () => {
  const { mountStickies } = await import('../src/stickies/react/index.js');
  const notice = { setAttribute: vi.fn(), remove: vi.fn(), textContent: '' };
  const root = { ownerDocument: { createElement: () => notice }, replaceChildren: vi.fn() };
  const failure = new Error('the container is gone');
  dom.createRoot.mockImplementationOnce(() => { throw failure; });
  const onError = vi.fn();
  const unmount = mountStickies({ root: root as never, mode: 'board', ui: {} as never, onError });
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
  expect(root.replaceChildren).toHaveBeenCalledWith(notice);
  expect(notice.textContent).toBe('Stickies could not be shown: the container is gone');
  unmount();
  expect(notice.remove).toHaveBeenCalledOnce();
});

import { afterEach, expect, it, vi } from 'vitest';
import { createDomPageContextReader } from '../page-context-reader.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('hands context off on focus, retains it outside the view, and clears it after a modal or session closes', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const session = new AbortController();
  const reader = createDomPageContextReader({ document }, { signal: session.signal });
  const [first, second, composer, modal] = Array.from({ length: 4 }, () => document.createElement('button'));
  document.body.append(first!, second!, composer!, modal!);
  const old = reader.publish({ element: first!, read: () => ({ route: '/old' }) });
  reader.publish({ element: first!, read: () => ({ route: '/first' }) });
  reader.publish({ element: second!, read: () => ({ route: '/second' }) });
  old();
  first!.focus();
  composer!.focus();
  expect(reader.readContext().route).toBe('/first');
  reader.publish({ element: first!, read: () => ({ route: '/updated' }) });
  reader.publish({ element: second!, read: () => ({ route: '/second' }) });
  expect(reader.readContext().route).toBe('/updated');
  second!.focus();
  expect(reader.readContext().route).toBe('/second');

  const readModal = vi.fn(() => ({ route: '/dialog' }));
  const releaseModal = reader.publish({ element: modal!, modal: true, read: readModal });
  expect(reader.readContext().route).toBe('/dialog');
  modal!.setAttribute('data-agent-private', '');
  expect(reader.readContext().route).toBe('');
  expect(readModal).toHaveBeenCalledTimes(1);
  modal!.hidden = true;
  expect(reader.readContext().route).toBe('/second');
  releaseModal();

  visibility.mockReturnValue('hidden');
  expect(reader.readContext().route).toBe('');
  visibility.mockReturnValue('visible');
  session.abort();
  expect(reader.readContext().route).toBe('');
});

it('bounds identifiers and filters private, hidden and unrelated item elements', () => {
  document.body.innerHTML = '<main><span></span><span data-agent-private></span><span hidden></span></main><aside></aside>';
  const root = document.querySelector('main')!;
  const [visible, privateItem, hidden] = [...root.children];
  const reader = createDomPageContextReader({ document });
  const id = 'a'.repeat(400);
  const visibleItem = { id, element: visible!, position: 3 };
  reader.publish({ element: root, read: () => ({
    route: '/records', tab: id,
    openRecord: { id: 'private-record', element: privateItem! },
    selection: { id: 'hidden-selection', element: hidden! },
    visibleItems: [
      { id: 'outside', element: document.querySelector('aside')!, position: 0 },
      { id: 'private', element: privateItem!, position: 1 },
      { id: 'hidden', element: hidden!, position: 2 },
      ...Array.from({ length: 60 }, () => visibleItem),
    ],
  }) });
  try {
    expect(reader.readContext()).toEqual({
      route: '/records', tab: id.slice(0, 256), openRecord: null, selection: null,
      visibleItems: Array.from({ length: 47 }, () => ({ id: id.slice(0, 256), position: 3 })),
    });
  } finally {
    reader.dispose();
  }
});

it('stops reading a published region moved to another document', () => {
  const root = document.createElement('main');
  document.body.append(root);
  const reader = createDomPageContextReader({ document });
  const read = vi.fn(() => ({ route: '/records' }));
  try {
    reader.publish({ element: root, read });
    expect(reader.readContext().route).toBe('/records');
    document.implementation.createHTMLDocument().body.append(root);
    expect(reader.readContext().route).toBe('');
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    reader.dispose();
  }
});

it('keeps the previous view when a modal inside a different view takes focus', () => {
  const reader = createDomPageContextReader({ document });
  const first = document.createElement('button');
  const second = document.createElement('section');
  const modal = document.createElement('button');
  second.append(modal);
  document.body.append(first, second);
  try {
    reader.publish({ element: first, read: () => ({ route: '/first' }) });
    reader.publish({ element: second, read: () => ({ route: '/second' }) });
    first.focus();
    const release = reader.publish({ element: modal, modal: true, read: () => ({ route: '/dialog' }) });
    modal.focus();
    expect(reader.readContext().route).toBe('/dialog');
    modal.remove();
    release();
    expect(reader.readContext().route).toBe('/first');
  } finally {
    reader.dispose();
  }
});

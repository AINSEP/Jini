// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WordProcessor, type WordProcessorHandle } from '../src/docs/editor/document.js';

afterEach(() => vi.unstubAllGlobals());

async function reopen(html: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout observer for the editor's floating toolbar.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const handle = createRef<WordProcessorHandle>();
  await act(async () => root.render(createElement(WordProcessor, {
    html, label: 'Draft', handle, Glyph: () => null, onChange: vi.fn(), onSelection: vi.fn(),
  })));
  await vi.waitFor(() => expect(handle.current?.read().html).toBeTruthy());
  const saved = handle.current!.read().html;
  await act(async () => root.unmount());
  host.remove();
  return saved;
}

it('keeps the font, size and color of saved text when it is reopened', async () => {
  const html = await reopen('<p><span style="font-family: Georgia; font-size: 18pt; color: red">Styled</span> <span style="line-height: 2">plain</span></p>');
  expect(html).toMatch(/<span style="font-family: ?Georgia; ?font-size: ?18pt; ?color: ?red;?">Styled<\/span>/u);
  expect(html.match(/<span/gu)).toHaveLength(1);
});

it('keeps both lines of a header inside the header when it is reopened', async () => {
  const html = await reopen('<div data-page-region="header">First line<br>Second line</div><p>Body</p>');
  expect(html).toMatch(/<div data-page-region="header">First line<br>Second line<\/div>/u);
});

it('refuses an image from a link that is over the size limit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const handle = createRef<WordProcessorHandle>();
  const readLink = async () => new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/png' });
  await act(async () => root.render(createElement(WordProcessor, {
    html: '<p>Text</p>', label: 'Draft', handle, Glyph: () => null, onChange: vi.fn(), onSelection: vi.fn(),
    imageSource: { images: [], resolve: async () => undefined, readLink },
  })));
  await vi.waitFor(() => expect(host.querySelector('button[aria-label="Image"]')).toBeTruthy());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Image"]')!.click());
  const field = host.querySelector<HTMLInputElement>('input[type="url"]')!;
  await act(async () => { field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await vi.waitFor(() => expect([...host.querySelectorAll('[role="status"]')].map((node) => node.textContent))
    .toContain('The image is larger than 10 MB. Choose a smaller one.'));
  expect(handle.current!.read().html).not.toContain('<img');
  await act(async () => root.unmount());
  host.remove();
});

it.each([
  ['a typed error', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' }),
    'The image is larger than 10 MB. Choose a smaller one.'],
  ['a raw error', Object.assign(new File([], 'broken.png', { type: 'image/png' }), {
    arrayBuffer: async () => { throw Object.assign(new Error('raw detail'), { code: 8 }); },
  }), 'Could not read the image.'],
])('says why a chosen image was not added after %s', async (_name, file, message) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(WordProcessor, {
    html: '<p>Text</p>', label: 'Draft', handle: createRef<WordProcessorHandle>(), Glyph: () => null, onChange: vi.fn(), onSelection: vi.fn(),
  })));
  await vi.waitFor(() => expect(host.querySelector('input[aria-label="Choose image"]')).toBeTruthy());
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Choose image"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(message));
  await act(async () => root.unmount());
  host.remove();
});

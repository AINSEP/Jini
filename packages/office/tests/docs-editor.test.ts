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

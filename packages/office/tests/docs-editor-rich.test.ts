// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WordProcessor, type WordProcessorHandle } from '../src/docs/editor/document.js';
import { cleanDocument } from '../src/docs/transforms.js';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function mount(props: Partial<Parameters<typeof WordProcessor>[0]>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const handle = createRef<WordProcessorHandle>();
  const onChange = vi.fn();
  await act(async () => root.render(createElement(WordProcessor, {
    html: '<p>Text</p>', label: 'Draft', handle, Glyph: () => null, onChange, onSelection: vi.fn(), ...props,
  })));
  await vi.waitFor(() => expect(handle.current?.read().html).toBeTruthy());
  return { host, handle, onChange, unmount: () => act(async () => root.unmount()) };
}

it('opens and saves every new kind of content without losing it', async () => {
  const html = '<details open><summary>More</summary><div data-type="detailsContent"><p>Hidden</p></div></details>'
    + '<p>Area <span data-type="inline-math" data-latex="x^2"></span> <span data-type="mention" data-id="Ada" data-label="Ada">@Ada</span></p>'
    + '<div data-type="block-math" data-latex="a+b"></div>'
    + '<div data-youtube-video><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe></div>'
    + '<div data-twitch-video><iframe src="https://player.twitch.tv/?video=123&amp;parent=localhost"></iframe></div>'
    + '<audio src="https://media.example.com/a.mp3" controls></audio><pre><code class="language-js">let a = 1;</code></pre>';
  const editor = await mount({ html });
  const saved = cleanDocument(editor.handle.current!.read().html);
  for (const part of ['<details', 'More</summary>', 'Hidden', 'data-latex="x^2"', 'data-latex="a+b"', 'data-type="mention"',
    'youtube-nocookie.com/embed/dQw4w9WgXcQ', 'player.twitch.tv/?video=123', 'media.example.com/a.mp3', 'language-js']) {
    expect(saved).toContain(part);
  }
  // Heading anchors and node ids stay out of the document, and opening it is not an edit.
  expect(saved).not.toContain('data-toc-id');
  expect(editor.onChange).not.toHaveBeenCalled();
  await editor.unmount();
});

it('loads no frame or sound from anywhere else', async () => {
  const editor = await mount({ html: '<div data-youtube-video><iframe src="https://evil.example/embed/x"></iframe></div><audio src="http://a.example/a.mp3"></audio><p>Kept</p>' });
  expect(editor.handle.current!.read().html).not.toMatch(/<iframe|<audio/u);
  await editor.unmount();
});

const menuItems = async (host: HTMLElement, name: string) => {
  const trigger = [...host.querySelectorAll('button')].find((button) => button.textContent === name)!;
  await act(async () => trigger.click());
  const items = [...host.querySelectorAll('[role="menu"] [role^="menuitem"] .jini-office-chrome-item-label')].map((item) => item.textContent);
  await act(async () => trigger.click());
  return items;
};

it('shows a host action in the File menu only when the host supplies it', async () => {
  const bare = await mount({});
  expect(await menuItems(bare.host, 'File')).toEqual(['Page setup', 'Header and footer']);
  await bare.unmount();
  const rename = vi.fn();
  const full = await mount({ chrome: { rename, exportFile: vi.fn() } });
  expect(await menuItems(full.host, 'File')).toEqual(['Export DOCX', 'Export PDF', 'Export Markdown', 'Export HTML', 'Page setup', 'Header and footer', 'Rename']);
  await full.unmount();
});

it('is read only in viewing mode', async () => {
  const editor = await mount({});
  await act(async () => editor.host.querySelector<HTMLButtonElement>('button[aria-label="Viewing mode"]')!.click());
  expect(editor.host.querySelector('.jini-office-docs-surface')!.getAttribute('contenteditable')).toBe('false');
  expect(editor.host.querySelector('.jini-office-chrome-toolbar')).toBeNull();
  await editor.unmount();
});

// jsdom has no layout, which the editor asks for when it scrolls an insert into view.
for (const type of [Range, Text]) Object.assign(type.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() });

it('keeps an inserted video when something else is inserted after it', async () => {
  const editor = await mount({});
  const submit = async (entry: string, label: string, value: string) => {
    const trigger = [...editor.host.querySelectorAll('button')].find((button) => button.textContent === 'Insert')!;
    await act(async () => trigger.click());
    await act(async () => [...editor.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === entry)!.click());
    const input = [...editor.host.querySelectorAll('label')].find((node) => node.textContent?.startsWith(label))!.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  };
  await submit('Video and audio', 'Video or audio address', 'https://youtu.be/dQw4w9WgXcQ');
  await submit('Video and audio', 'Video or audio address', 'https://media.example.com/a.mp3');
  const html = editor.handle.current!.read().html;
  expect(html).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ');
  expect(html).toContain('media.example.com/a.mp3');
  await editor.unmount();
});

import { createRef } from 'react';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichTextEditor, WordProcessor, type WordProcessorHandle } from './index.js';
import { menuShift } from './tool-primitives.js';

beforeEach(() => {
  // jsdom has no geometry for ProseMirror's selection scrolling.
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
});

afterEach(() => vi.unstubAllGlobals());

// jsdom has no layout observer for the editor's floating toolbar.
function stubResizeObserver() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
}

describe('document editor', () => {
  it('moves the less used buttons into More tools when the editor is narrow', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private report: (entries: { contentRect: { width: number } }[]) => void) {}
      observe() { this.report([{ contentRect: { width: 500 } }]); }
      unobserve() {}
      disconnect() {}
    });
    render(<WordProcessor html="<p>Draft</p>" label="Draft" Glyph={() => null} onChange={vi.fn()} onSelection={vi.fn()} />);
    const more = await screen.findByRole('button', { name: 'More tools' });
    expect(screen.queryByRole('button', { name: 'Strikethrough' })).toBeNull();
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'Strikethrough' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear formatting' })).toBeVisible();
  });

  it('moves a menu back inside the window from either edge', () => {
    expect(menuShift({ left: 300, right: 420, width: 390 })).toBe(-38);
    expect(menuShift({ left: -20, right: 200, width: 390 })).toBe(28);
    expect(menuShift({ left: 20, right: 200, width: 390 })).toBe(0);
  });

  it('round-trips Markdown source edits into the rich text view without emitting twice', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor initialMarkdown="# Original" onChange={onChange} />);
    expect(await screen.findByRole('heading', { name: 'Original' })).toBeVisible();
    const source = screen.getByRole('button', { name: 'Markdown source' });
    fireEvent.click(source);
    const input = screen.getByRole('textbox', { name: 'Document content (Markdown)' });
    expect(input).toHaveValue('# Original');
    fireEvent.change(input, { target: { value: '## Revised\n\n**Important**' } });
    fireEvent.click(source);
    expect(screen.getByRole('heading', { name: 'Revised', level: 2 })).toBeVisible();
    expect(screen.getByText('Important').tagName).toBe('STRONG');
    expect(onChange.mock.calls).toEqual([[{ markdown: '## Revised\n\n**Important**' }]]);
  });

  it('undoes and redoes a heading change and emits Markdown for each change', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor initialMarkdown={'Original\n\nBody text'} onChange={onChange} />);
    const heading = await screen.findByRole('combobox', { name: 'Heading style' });
    fireEvent.change(heading, { target: { value: '2' } });
    expect(await screen.findByRole('heading', { name: 'Original', level: 2 })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Original' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(await screen.findByRole('heading', { name: 'Original', level: 2 })).toBeVisible();
    expect(onChange.mock.calls).toEqual([
      [{ markdown: '## Original\n\nBody text' }],
      [{ markdown: 'Original\n\nBody text' }],
      [{ markdown: '## Original\n\nBody text' }],
    ]);
  });

  it('resolves a persisted asset reference through the host', async () => {
    const resolve = vi.fn(async () => 'blob:document-image');
    render(<RichTextEditor initialMarkdown="![Diagram](library-image:chart_1)" onChange={vi.fn()}
      imageSource={{ images: [], resolve }} />);
    expect(await screen.findByRole('img', { name: 'Diagram' })).toHaveAttribute('src', 'blob:document-image');
    expect(resolve.mock.calls).toEqual([[{ id: 'chart_1' }]]);
  });

  it('refuses external references and renders failed asset lookups as text', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const resolve = vi.fn(async () => { throw new Error('missing'); });
    render(<RichTextEditor initialMarkdown={'![Remote](https://example.invalid/map.png)\n\n![Missing](library-image:missing)'}
      onChange={vi.fn()} imageSource={{ images: [], resolve }} />);
    expect(await screen.findByText('Missing is unavailable.')).toBeVisible();
    expect(screen.getByText('Remote is unavailable.')).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(resolve.mock.calls).toEqual([[{ id: 'missing' }]]);
  });

  it('ignores an earlier asset lookup when the host replaces the document content', async () => {
    stubResizeObserver();
    let resolveFirst!: (url: string) => void;
    const pending = new Promise<string>(resolve => { resolveFirst = resolve; });
    const resolve = vi.fn(({ id }: { id: string }) => id === 'first' ? pending : Promise.resolve('blob:second'));
    const props = { label: 'Draft', Glyph: () => null, onChange: vi.fn(), onSelection: vi.fn(),
      imageSource: { images: [], resolve }, readOnly: true };
    const view = render(<WordProcessor {...props} html='<span data-library-image="library-image:first" aria-label="First map"></span>' />);
    expect(await screen.findByText('Loading First map…')).toBeVisible();
    view.rerender(<WordProcessor {...props} html='<span data-library-image="library-image:second" aria-label="Second map"></span>' />);
    await act(async () => resolveFirst('blob:first'));
    expect(await screen.findByRole('img', { name: 'Second map' })).toHaveAttribute('src', 'blob:second');
    expect(screen.queryByRole('img', { name: 'First map' })).toBeNull();
    expect(resolve.mock.calls).toEqual([[{ id: 'first' }], [{ id: 'second' }]]);
  });

  it.each(['http://example.invalid/map.png', 'https://user@example.invalid/map.png'])(
    'rejects an unsupported image URL before any request (%s)', async url => {
      stubResizeObserver();
      const fetch = vi.fn();
      render(<WordProcessor html="<p>Draft</p>" label="Draft" Glyph={() => null}
        fetchImage={fetch} onChange={vi.fn()} onSelection={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: /^Image$/ }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Image URL' }), { target: { value: url } });
      fireEvent.submit(screen.getByRole('button', { name: 'Fetch and insert image' }).closest('form')!);
      expect(await screen.findByText('Choose a public HTTPS image URL.')).toBeVisible();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('renders a Markdown checklist and inserts a three-column table', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor initialMarkdown={'- [x] Reviewed\n\n| Item | Status |\n| --- | --- |\n| Draft | Open |'}
      onChange={onChange} />);
    expect(await screen.findByRole('checkbox')).toBeChecked();
    const table = await screen.findByRole('table');
    expect(table.querySelectorAll('tr')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }));
    const tables = await screen.findAllByRole('table');
    expect(tables).toHaveLength(2);
    expect(tables[0]!.querySelectorAll('tr')).toHaveLength(3);
    expect(tables[0]!.querySelectorAll('thead th, tr:first-child th')).toHaveLength(3);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0].markdown).toContain('| Draft | Open   |');
  });

  it('fetches an HTTPS image through the host without credentials and embeds the raster', async () => {
    stubResizeObserver();
    const fetchImage = vi.fn<typeof fetch>(async () => new Response(Uint8Array.from([137, 80, 78, 71]), {
      headers: { 'content-type': 'image/png; charset=binary' },
    }));
    const onChange = vi.fn();
    render(<WordProcessor html="<p>Draft</p>" label="Draft" Glyph={() => null}
      fetchImage={fetchImage} onChange={onChange} onSelection={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Image$/ }));
    const url = 'https://example.invalid/map.png';
    fireEvent.change(screen.getByRole('textbox', { name: 'Image URL' }), { target: { value: url } });
    fireEvent.submit(screen.getByRole('button', { name: 'Fetch and insert image' }).closest('form')!);
    expect(await screen.findByRole('img', { name: 'Image' })).toHaveAttribute('src', 'data:image/png;base64,iVBORw==');
    expect(fetchImage).toHaveBeenCalledTimes(1);
    const [address, options] = fetchImage.mock.calls[0]!;
    expect(String(address)).toBe(url);
    expect(options?.credentials).toBe('omit');
    expect(options?.referrerPolicy).toBe('no-referrer');
    expect(onChange.mock.calls[0]?.[0]).toContain('src="data:image/png;base64,iVBORw=="');
  });

  it('keeps the font, size and color of saved text when it is reopened', async () => {
    stubResizeObserver();
    const handle = createRef<WordProcessorHandle>();
    render(<WordProcessor html='<p><span style="font-family: Georgia; font-size: 18pt; color: red">Styled</span> <span style="line-height: 2">plain</span></p>'
      label="Draft" handle={handle} Glyph={() => null} onChange={vi.fn()} onSelection={vi.fn()} />);
    await waitFor(() => expect(handle.current?.read().html).toContain('Styled'));
    const { html } = handle.current!.read();
    expect(html).toMatch(/<span style="font-family: ?Georgia; ?font-size: ?18pt; ?color: ?red;?">Styled<\/span>/u);
    expect(html.match(/<span/gu)).toHaveLength(1);
  });

  it('applies the current HTML revision and refuses stale and read-only writes', async () => {
    stubResizeObserver();
    const handle = createRef<WordProcessorHandle>();
    const onChange = vi.fn();
    const props = { html: '<p>First</p>', label: 'Draft', handle, Glyph: () => null, onChange, onSelection: vi.fn() };
    const view = render(<WordProcessor {...props} />);
    await waitFor(() => expect(handle.current?.read().html).toBe('<p>First</p>'));
    const initial = handle.current!.read();
    act(() => expect(handle.current!.update(initial.revision, '<p>Second</p>')).toBe(true));
    expect(handle.current!.update(initial.revision, '<p>Stale</p>')).toBe(false);
    expect(onChange.mock.calls).toEqual([['<p>Second</p>']]);
    view.rerender(<WordProcessor {...props} html="<p>Second</p>" readOnly />);
    expect(handle.current!.update(handle.current!.read().revision, '<p>Blocked</p>')).toBe(false);
    expect(handle.current!.read().html).toBe('<p>Second</p>');
  });
});


function liveEditor(label: string) {
  return (screen.getByRole('textbox', { name: label }) as HTMLElement & { editor: Editor }).editor;
}

it.each([
  ['code block', '<pre><code>sample</code></pre>', 'pre'],
  ['table', '<table><tbody><tr><td><p>Cell</p></td></tr></tbody></table>', 'table'],
  ['list', '<ul><li><p>Item</p></li></ul>', 'ul'],
  ['blockquote', '<blockquote><p>Quote</p></blockquote>', 'blockquote'],
  ['heading', '<h2>Heading</h2>', 'h2'],
  ['image', '<img src="data:image/png;base64,iVBORw0KGgo=" alt="Map">', 'img'],
  ['page break', '<div data-page-break="true"></div>', '[data-page-break]'],
])('opens and reloads HTML with a final %s without reporting an edit', async (_name, block, selector) => {
  stubResizeObserver();
  const handle = createRef<WordProcessorHandle>();
  const onChange = vi.fn();
  const props = { label: 'Draft', handle, Glyph: () => null, onChange, onSelection: vi.fn() };
  const view = render(<WordProcessor {...props} html={`<p>Start</p>${block}`} />);
  await waitFor(() => expect(liveEditor('Draft').isInitialized).toBe(true));
  const saved = new DOMParser().parseFromString(handle.current!.read().html, 'text/html');
  const last = saved.body.lastElementChild!;
  expect(last.matches(selector) || last.querySelector(selector) !== null).toBe(true);
  expect(onChange).not.toHaveBeenCalled();

  const editor = liveEditor('Draft');
  await act(async () => {
    editor.view.dom.focus();
    editor.commands.setTextSelection(3);
    editor.view.dom.blur();
  });
  expect(onChange).not.toHaveBeenCalled();

  view.rerender(<WordProcessor {...props} html={`<p>Reloaded</p>${block}`} />);
  const reloaded = handle.current!.read().html;
  expect(reloaded).toContain('<p>Reloaded</p>');
  expect(reloaded).not.toMatch(/<p><\/p>$/u);
  expect(onChange).not.toHaveBeenCalled();
});

it('reports HTML edits before and after a final block without saving a spare paragraph', async () => {
  stubResizeObserver();
  const handle = createRef<WordProcessorHandle>();
  const onChange = vi.fn();
  const props = { label: 'Draft', handle, Glyph: () => null, onChange, onSelection: vi.fn() };
  const block = '<pre><code>sample</code></pre>';
  const view = render(<WordProcessor {...props} html={block} />);
  await waitFor(() => expect(liveEditor('Draft').isInitialized).toBe(true));
  expect(handle.current!.read().html).toBe(block);
  expect(onChange).not.toHaveBeenCalled();

  const editor = liveEditor('Draft');
  await act(async () => {
    editor.view.dom.focus();
    editor.commands.setTextSelection(3);
    editor.view.dom.blur();
  });
  expect(onChange).not.toHaveBeenCalled();

  const updated = `<p>Replacement</p>${block}`;
  view.rerender(<WordProcessor {...props} html={updated} />);
  expect(handle.current!.read().html).toBe(updated);
  expect(onChange).not.toHaveBeenCalled();

  await act(async () => editor.view.dispatch(editor.state.tr.insertText('!', 12)));
  expect(onChange.mock.calls).toEqual([[`<p>Replacement!</p>${block}`]]);
  await act(async () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    editor.view.dispatch(editor.state.tr.insertText('After'));
  });
  expect(onChange.mock.lastCall).toEqual([`<p>Replacement!</p>${block}<p>After</p>`]);
  expect(onChange).toHaveBeenCalledTimes(2);
});

it('keeps a final Markdown heading silent through focus and selection and reports typing below it', async () => {
  const onChange = vi.fn();
  render(<RichTextEditor initialMarkdown="# Heading" onChange={onChange} />);
  const heading = await screen.findByRole('heading', { name: 'Heading' });
  expect(heading).toBeVisible();
  const editor = liveEditor('Document content');
  await act(async () => {
    editor.view.dom.focus();
    editor.commands.setTextSelection(3);
    editor.view.dom.blur();
  });
  expect(onChange).not.toHaveBeenCalled();

  await act(async () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    editor.view.dispatch(editor.state.tr.insertText('After'));
  });
  expect(onChange.mock.calls).toEqual([[{ markdown: '# Heading\n\nAfter' }]]);
});

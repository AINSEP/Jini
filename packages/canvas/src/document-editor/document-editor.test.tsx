import { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichTextEditor, WordProcessor, type WordProcessorHandle } from './index.js';

beforeEach(() => {
  // jsdom has no geometry for ProseMirror's selection scrolling.
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('document editor', () => {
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

  it('applies the current HTML revision and refuses stale and read-only writes', async () => {
    // jsdom has no layout observer for the editor's floating toolbar.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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

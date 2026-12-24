import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CodeEditor } from './index.js';

it('preserves native editing and selects a logical line after newline normalization', () => {
  const onChange = vi.fn();
  const { rerender } = render(<CodeEditor label="Source" value={'ab\r\n\tcd\n'} onChange={onChange} jumpToLine={2} />);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Source' });
  expect([field.selectionStart, field.selectionEnd]).toEqual([3, 6]);
  fireEvent.change(field, { target: { value: 'new' } });
  expect(onChange).toHaveBeenCalledWith('new');
  rerender(<CodeEditor label="Source" value="new" readOnly />);
  expect(field.readOnly).toBe(true);
});

it('passes the scheme to the highlighter and replaces stale colors with the current text', async () => {
  const highlighter = {
    highlight: vi.fn(async ({ code }: { code: string }) => {
      if (code === 'new') throw new Error('Unavailable');
      return '<pre><code><span style="color: red">old</span></code></pre>';
    }),
  };
  const { container, rerender } = render(<CodeEditor label="Source" language="text" scheme="dark" highlighter={highlighter} value="old" />);
  await waitFor(() => expect(container.querySelector('span[style="color: red"]')?.textContent).toBe('old'));
  expect(highlighter.highlight).toHaveBeenCalledWith({ code: 'old', lang: 'text' }, { scheme: 'dark' });
  rerender(<CodeEditor label="Source" language="text" scheme="dark" highlighter={highlighter} value="new" />);
  expect(container.querySelector('.jini-code-editor__line')?.textContent).toBe('new');
});

it('recolors the same code when the document scheme changes', async () => {
  const root = document.documentElement;
  const saved = root.getAttribute('data-theme');
  const highlighter = {
    highlight: vi.fn(async (_request: { code: string; lang: string }, options?: { scheme?: string }) =>
      '<pre><code><span data-scheme="' + options?.scheme + '">const x</span></code></pre>'),
  };
  try {
    root.setAttribute('data-theme', 'light');
    const { container } = render(<CodeEditor label="Source" language="text" highlighter={highlighter} value="const x" />);
    await waitFor(() => expect(container.querySelector('[data-scheme="light"]')).toHaveTextContent('const x'));
    root.setAttribute('data-theme', 'dark');
    await waitFor(() => expect(container.querySelector('[data-scheme="dark"]')).toHaveTextContent('const x'));
    expect(container.querySelector('[data-scheme="light"]')).toBeNull();
    expect(highlighter.highlight).toHaveBeenLastCalledWith({ code: 'const x', lang: 'text' }, { scheme: 'dark' });
  } finally {
    if (saved === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', saved);
  }
});

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InteractiveHtmlEditor, useInteractiveHtmlEditor } from '../../../../adapters/grapesjs/index.js';

const initial = '<p>Authored</p><script>document.querySelector("p").textContent = "Runtime";</script>';

function mount(options: { scriptPreview?: boolean } = {}) {
  const onChange = vi.fn();
  const flush = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined);
  const hook: typeof useInteractiveHtmlEditor = () => ({ containerRef: { current: null }, flush, sourceError: undefined });
  const component = (html: string) => <InteractiveHtmlEditor html={html} onChange={onChange}
    {...options} useInteractiveHtmlEditorHook={hook} />;
  const { rerender } = render(component(initial));
  return { onChange, flush, update: (html: string) => rerender(component(html)) };
}

describe('interactive script preview', () => {
  it('starts in an opaque frame and uses authored edits for refresh and reset', async () => {
    const { onChange, flush, update } = mount();
    expect(screen.queryByTitle('Animation preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play animations' }));
    const frame = await screen.findByTitle('Animation preview');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain(initial);

    const edited = initial.replace('Authored', 'Edited');
    update(edited);
    await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain(edited));

    const pending = edited.replace('Edited', 'Flushed');
    flush.mockResolvedValue(pending);
    fireEvent.click(screen.getByRole('button', { name: 'Reset preview' }));
    await waitFor(() => expect(screen.getByTitle('Animation preview')).not.toBe(frame));
    expect(screen.getByTitle('Animation preview').getAttribute('srcdoc')).toContain(pending);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Stop preview' }));
    expect(screen.queryByTitle('Animation preview')).toBeNull();
  });

  it('keeps a freshly flushed reset when an older authored refresh is queued', async () => {
    const { flush, update } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Play animations' }));
    await screen.findByTitle('Animation preview');

    update(initial.replace('Authored', 'Older'));
    const latest = initial.replace('Authored', 'Latest');
    flush.mockResolvedValue(latest);
    fireEvent.click(screen.getByRole('button', { name: 'Reset preview' }));

    await act(() => new Promise(resolve => setTimeout(resolve, 300)));
    expect(screen.getByTitle('Animation preview').getAttribute('srcdoc')).toContain(latest);
  });

  it('honors the host preview setting', () => {
    mount({ scriptPreview: false });
    expect(screen.queryByRole('button', { name: 'Play animations' })).toBeNull();
  });
});

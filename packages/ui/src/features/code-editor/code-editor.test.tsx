import { fireEvent, render, screen } from '@testing-library/react';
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

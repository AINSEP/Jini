import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatDockHeader } from '../ChatDockHeader.js';

describe('ChatDockHeader', () => {
  it('shows only the buttons it was given handlers for', () => {
    const onClose = vi.fn();
    render(<ChatDockHeader title="Assistant" onClose={onClose} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

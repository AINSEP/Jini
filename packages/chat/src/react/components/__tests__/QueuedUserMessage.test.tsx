import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { QueuedUserMessage } from '../QueuedUserMessage.js';

const report = { path: 'attachment:report', name: 'report.pdf', kind: 'file' as const };

describe('QueuedUserMessage', () => {
  it('renders one ordinary user bubble with its Queued tag inside and icon-only named actions', () => {
    const { container } = render(<QueuedUserMessage prompt={{ text: 'Keep **this**\nexactly.', onCancel: vi.fn(), onSendNow: vi.fn() }} />);
    expect(container.querySelectorAll('.jini-message-user')).toHaveLength(1);
    const bubble = container.querySelector('.jini-message-content')!;
    expect(bubble).toHaveTextContent('Keep **this**');
    expect(bubble.textContent).toContain('Keep **this**\nexactly.');
    expect(within(bubble as HTMLElement).getByRole('status')).toHaveTextContent(/^Queued$/);
    const send = screen.getByRole('button', { name: 'Send now' });
    const remove = screen.getByRole('button', { name: 'Remove queued message' });
    // Drawn icons, not text characters.
    expect(send.textContent).toBe('');
    expect(remove.textContent).toBe('');
    expect(send.querySelector('svg')).not.toBeNull();
    expect(remove.querySelector('svg')).not.toBeNull();
    expect(send.innerHTML).not.toBe(remove.innerHTML);
    expect(send.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(remove.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('chat-pane-queued')).not.toHaveAttribute('data-message-id');
  });

  it('calls only the chosen action and supports keyboard activation', async () => {
    const onCancel = vi.fn();
    const onSendNow = vi.fn();
    const user = userEvent.setup();
    render(<QueuedUserMessage prompt={{ text: 'next', onCancel, onSendNow }} />);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Send now' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSendNow).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard(' ');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSendNow).toHaveBeenCalledTimes(1);
  });

  it.each([{ busy: true }, { disabled: true }])('blocks Send now while retaining removal for %j', state => {
    const onSendNow = vi.fn();
    const onCancel = vi.fn();
    render(<QueuedUserMessage prompt={{ text: 'next', onCancel, onSendNow, ...state }} />);
    const send = screen.getByRole('button', { name: 'Send now' });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(onSendNow).not.toHaveBeenCalled();
    // Removal remains available during uploads/cancellation; Q1 owns aborting this input's work.
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued message' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('chat-pane-queued')).toHaveAttribute('aria-busy', String('busy' in state));
  });

  it('keeps legacy cancellation-only prompts usable without an active Send now action', () => {
    render(<QueuedUserMessage prompt={{ text: 'legacy', onCancel: vi.fn() }} />);
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove queued message' })).toBeEnabled();
  });

  it('preserves folder chips, host-rendered attachments, and injected translation/gallery hooks', () => {
    const open = vi.fn();
    const close = vi.fn();
    const useTHook = vi.fn(() => (key: string) => `translated:${key}`);
    const useAttachmentGalleryHook = vi.fn(() => ({ opened: report, open, close, navigation: undefined }));
    render(<QueuedUserMessage prompt={{ text: 'see attached', folders: ['/work/docs'], attachments: [report], onCancel: vi.fn() }}
      useTHook={useTHook} useAttachmentGalleryHook={useAttachmentGalleryHook}
      renderAttachment={attachment => <b>{attachment.name.toUpperCase()}</b>} />);
    expect(useTHook).toHaveBeenCalled();
    expect(useAttachmentGalleryHook).toHaveBeenCalledWith({ attachments: [report] });
    expect(screen.getByText('translated:Queued')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'translated:Send now' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'translated:Remove queued message' })).toBeEnabled();
    expect(screen.getByLabelText('/work/docs')).toHaveTextContent('docs');
    fireEvent.click(screen.getByRole('button', { name: 'Open report.pdf' }));
    expect(open).toHaveBeenCalledWith(report);
    expect(screen.getByText('REPORT.PDF')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'report.pdf preview' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledTimes(1);
  });
});

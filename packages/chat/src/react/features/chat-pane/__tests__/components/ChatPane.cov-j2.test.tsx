import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SECRET_REDACTED_NOTICE, type RedactUserText } from '../../../../../core/user-text-redaction.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';
import type { ChatPaneAgent } from '../../types.js';

const agents: ChatPaneAgent[] = [{ id: 'codex', name: 'Codex CLI', available: true }];

describe('ChatPane secret redaction notice', () => {
  it('sends only the redacted text and tells the person a key was removed', async () => {
    const transport = createFakeChatTransport();
    // A host policy fake: whatever follows "key:" counts as a credential. No real secret shape needed.
    const redactUserText: RedactUserText = ({ text }) => {
      const redacted = text.replace(/key:\S+/u, 'key:[removed]');
      return { text: redacted, secretRedacted: redacted !== text, count: redacted === text ? 0 : 1 };
    };
    const onSecretRedacted = vi.fn();
    renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} redactUserText={redactUserText} onSecretRedacted={onSecretRedacted} />);
    expect(screen.queryByText(SECRET_REDACTED_NOTICE)).toBeNull();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: `deploy with key:${'x'.repeat(8)}` } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });

    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.history.at(-1)?.content).toBe('deploy with key:[removed]');
    expect((await screen.findByText(SECRET_REDACTED_NOTICE)).closest('[role="status"]')).not.toBeNull();
    expect(onSecretRedacted).toHaveBeenCalledWith({ secretRedacted: true, count: 1 });
    act(() => transport.finish([]));
  });
});

it('explains an unresolved model above the composer without showing an upload spinner', async () => {
  const user = userEvent.setup();
  const transport = createFakeChatTransport();
  const claude: ChatPaneAgent = {
    id: 'claude', name: 'Claude Code', available: true,
    models: [{ id: 'sonnet', label: 'Sonnet', identityKind: 'alias' }],
    defaultModelResolution: { status: 'unresolved', reason: 'No concrete model discovered.' },
    modelCatalog: { source: 'offline-fallback', freshness: 'offline-fallback', coverage: 'configured',
      fetchedAt: '2026-10-08T00:00:00.000Z', expiresAt: '2026-10-08T00:15:00.000Z', launchFingerprint: 'fixture' },
  };
  const { container } = renderWithChatSurfaces(<ChatPane transport={transport} agents={[claude]} selection={{ agentId: 'claude' }} />);
  await user.type(screen.getByRole('textbox'), 'Keep this draft');
  const notice = screen.getByText('Choose a model to send.');
  expect(notice.closest('[role="status"]')).toHaveClass('jini-chat-pane__blocker');
  expect(notice.closest('[role="status"]')?.querySelector('svg')).toBeNull();
  expect(container.querySelector('.jini-composer-footer')).not.toContainElement(notice);
  const send = screen.getByRole('button', { name: 'Send' });
  expect(send).toBeDisabled();
  expect(send).toHaveAttribute('title', 'Choose a model to send.');
  await user.click(send);
  expect(transport.calls).toEqual([]);
  expect(screen.getByRole('textbox')).toHaveValue('Keep this draft');
});

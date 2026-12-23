import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function warnings(): string[] {
  const warn = vi.mocked(console.warn);
  return warn.mock.calls.map((call) => String(call[0])).filter((message) => message.startsWith('ChatPane:'));
}

describe('ChatPane missing-control warning', () => {
  it('warns once per mount under StrictMode, naming only missing, undeclared props', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderWithChatSurfaces(
      <StrictMode>
        <ChatPane transport={createFakeChatTransport()} agents={[]} workingDirectoryControlPlacement="none" omittedControls={['composerSlots']} isDevMode />
      </StrictMode>,
    );
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('ChatPane: uploadAttachments not passed');
    expect(warnings()[0]).not.toMatch(/runtimeAccess|workingDirectoryAccess|composerSlots not/);
  });

  it('is silent unless the host says this is a dev build', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} />);
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} isDevMode={false} />);
    expect(warnings()).toEqual([]);
  });
});

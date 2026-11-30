import { act, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AssistantConversation } from '../../../core/assistant-client/messages.js';
import { conv, createFakePort, deferred, mount, settle } from './assistant-chats.fixtures.js';

describe('host-supplied conversation ownership', () => {
  it('retains kind on list, optimistic rename and the following list refresh', async () => {
    const desktop: AssistantConversation = { ...conv('desktop'), kind: 'desktop' };
    const site: AssistantConversation = { ...conv('site'), kind: 'site' };
    const { port } = createFakePort({ conversations: [desktop, site] });
    const { result } = await mount(port);
    expect(result.current.conversations).toEqual([desktop, site]);
    const pending = deferred();
    port.renameConversation.mockImplementationOnce(() => pending.promise);
    let renamed!: Promise<void>;
    act(() => { renamed = result.current.rename({ id: 'desktop', title: 'Renamed' }); });
    expect(result.current.conversations).toEqual([{ ...desktop, title: 'Renamed', titleSource: 'manual' }, site]);
    await act(async () => { pending.resolve(); await renamed; });
    await settle();
    expect(result.current.conversations).toEqual([desktop, site]);
  });

  it('retains kind returned by the host when creating an empty conversation', async () => {
    const desktop: AssistantConversation = { ...conv('created'), kind: 'desktop' };
    const { port } = createFakePort();
    port.createConversation.mockResolvedValueOnce(desktop);
    const { result } = await mount(port);
    await act(async () => { await result.current.create({}); });
    await waitFor(() => expect(result.current.activeId).toBe('created'));
    expect(result.current.conversations).toEqual([desktop]);
    expect(result.current.initialMessages).toEqual([]);
  });
});

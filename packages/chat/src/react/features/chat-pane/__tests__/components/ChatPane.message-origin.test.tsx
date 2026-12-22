import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { isPersonEvent } from '../../../../util/person-event.js';
import { ChatPane } from '../../components/ChatPane.js';
import type { ChatPaneComposerHandle } from '../../types.js';

// jsdom events are never trusted, so a test has to say when an event is the person's.
vi.mock('../../../../util/person-event.js', () => ({ isPersonEvent: vi.fn() }));

const agents = [{ id: 'a', name: 'Agent', available: true }];

beforeEach(() => {
  __resetComposerDraftCacheForTests();
  vi.mocked(isPersonEvent).mockReturnValue(true);
});

function renderPane({ initialDraft }: { initialDraft?: string } = {}) {
  const transport = createFakeChatTransport();
  const origins: (string | undefined)[] = [];
  const handle = createRef<ChatPaneComposerHandle | null>();
  renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialSelection={{ agentId: 'a' }}
    composerHandle={handle} {...(initialDraft ? { initialDraft } : {})}
    runContext={({ origin }) => { origins.push(origin); return {}; }} />);
  return { transport, origins, handle };
}

const type = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
const send = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });

it("marks what the person types and sends as 'composer'", async () => {
  const { origins } = renderPane();
  type('hello');
  await send();
  expect(origins).toEqual(['composer']);
});

it("marks a send that code clicked as 'programmatic'", async () => {
  const { origins } = renderPane();
  type('hello');
  vi.mocked(isPersonEvent).mockReturnValue(false);
  await send();
  expect(origins).toEqual(['programmatic']);
});

it("keeps inserted text 'programmatic' after an edit, until the composer is emptied", async () => {
  const { transport, origins, handle } = renderPane();
  act(() => handle.current!.insertText('from code'));
  type('from code, edited');
  await send();
  await act(async () => transport.finish());
  type('typed afresh');
  await send();
  expect(origins).toEqual(['programmatic', 'composer']);
});

it("keeps the person's own dictation 'composer'", async () => {
  const { origins, handle } = renderPane();
  act(() => handle.current!.insertDictation!('spoken words'));
  await send();
  expect(origins).toEqual(['composer']);
});

it("treats a draft the pane opened with as 'programmatic'", async () => {
  const { origins } = renderPane({ initialDraft: 'a template' });
  await send();
  expect(origins).toEqual(['programmatic']);
});

it('keeps typed messages typed through the queue', async () => {
  const { transport, origins } = renderPane();
  type('first');
  await send();
  type('queued one');
  await send();
  type('queued two');
  await send();
  await act(async () => transport.finish());
  expect(origins).toEqual(['composer', 'composer']);
});

it("sends joined queued text as 'programmatic' when any part was", async () => {
  const { transport, origins, handle } = renderPane();
  type('first');
  await send();
  type('typed');
  await send();
  act(() => handle.current!.insertText('inserted'));
  await send();
  await act(async () => transport.finish());
  expect(origins).toEqual(['composer', 'programmatic']);
});

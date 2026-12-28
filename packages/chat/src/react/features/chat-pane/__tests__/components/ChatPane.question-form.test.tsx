import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';

const agents = [{ id: 'a', name: 'Agent', available: true }];
const reply = '<question-form id="brief" title="Brief">{"questions":[{"id":"name","label":"Project name","type":"text"}]}</question-form>';

beforeEach(() => __resetComposerDraftCacheForTests());

async function renderAskedPane() {
  const transport = createFakeChatTransport();
  const startRun = vi.spyOn(transport, 'startRun');
  renderWithChatSurfaces(<ChatPane transport={transport} agents={agents} initialSelection={{ agentId: 'a' }} />);
  fireEvent.change(composer(), { target: { value: 'start' } });
  await click('Send');
  await act(async () => transport.emit({ kind: 'text', text: reply }));
  return { transport, startRun };
}

const composer = () => document.querySelector('textarea.jini-composer-input, .jini-composer textarea') as HTMLTextAreaElement;
const answer = () => screen.getByRole('textbox', { name: /project name/i });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const lastPrompt = (startRun: { mock: { calls: unknown[][] } }) => JSON.stringify(startRun.mock.calls.at(-1));

it('lets a text question card be filled in and sends the answer as the next turn', async () => {
  const { transport, startRun } = await renderAskedPane();
  await act(async () => transport.finish());

  expect(screen.queryByText('Answered')).toBeNull();
  expect(answer()).toHaveProperty('disabled', false);
  fireEvent.change(composer(), { target: { value: 'unsent draft' } });
  fireEvent.change(answer(), { target: { value: 'Orchard' } });
  await click('Continue');

  expect(startRun).toHaveBeenCalledTimes(2);
  expect(lastPrompt(startRun)).toContain('[form answers — brief]\\n- Project name: Orchard');
  expect(screen.getByText('Answered')).toBeTruthy();
  expect(answer()).toHaveProperty('value', 'Orchard');
  expect(composer()).toHaveProperty('value', 'unsent draft');
});

it('locks the card while its answer waits for the running reply, and reopens it on cancel', async () => {
  await renderAskedPane();
  fireEvent.change(answer(), { target: { value: 'Orchard' } });
  await click('Continue');

  expect(screen.getByText('Answered')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  await click('Remove queued message');
  expect(screen.queryByText('Answered')).toBeNull();
});

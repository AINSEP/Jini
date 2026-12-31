import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithChatSurfaces } from './fake-chat-surfaces.js';
import { createFakeChatTransport } from '../hooks/testing/fake-transport.js';
import { JiniChatProvider } from '../components/JiniChatProvider.js';
import { ChatPane } from '../features/chat-pane/components/ChatPane.js';
import { createScreenRegistry } from '../screens.js';

afterEach(cleanup);

it.each(['main', 'dock'])('shares the host setting with the %s chat pane', async surface => {
  const transport = createFakeChatTransport();
  const engine = { id: 'sample', version: '1', instructions: '', Screen: () => <span>Drawn result</span> };
  const load = vi.fn(async () => engine);
  const registry = createScreenRegistry({ entries: [{ ...engine, load }] });
  const screens = { registry, host: { colorScheme: 'light' as const, theme: {} }, openLink: vi.fn() };
  const pane = <ChatPane transport={transport} agents={[{ id: 'local', name: 'Local', available: true }]}
    executionMode="api" apiModeAvailable byokRuntime={{ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' }}
    initialMessages={[{ role: 'assistant', id: 'saved', content: '```screen sample@1\nresult\n```', runStatus: 'succeeded' }]} />;
  const view = (enabled: boolean) => <JiniChatProvider transport={transport} {...(enabled ? { screens } : {})}>
    {surface === 'dock' ? <JiniChatProvider transport={transport}>{pane}</JiniChatProvider> : pane}
  </JiniChatProvider>;
  const { rerender } = renderWithChatSurfaces(view(false));
  const original = document.querySelector(".jini-chat-pane");
  expect(load).not.toHaveBeenCalled();
  rerender(view(true));
  expect(document.querySelector(".jini-chat-pane") === original).toBe(true);
  expect(await screen.findByText('Drawn result')).toBeTruthy();
  const picker = screen.getByRole('button', { name: 'Choose agent' });
  expect(picker.textContent).toContain('2.5 Flash…');
  expect(picker.title).toBe('Google Gemini · gemini-2.5-flash-lite');
  rerender(view(false));
  expect(screen.queryByText('Drawn result')).toBeNull();
});

// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { App } from './App.js';
import { HostProviders } from './host-providers.js';

it('opens the playground home, chat pane included, under the providers the host mounts', () => {
  const html = renderToString(<HostProviders><App /></HostProviders>);
  expect(html).toContain('jini-chat-pane');
  expect(html).toContain('Ask Jini about Starter Site');
});

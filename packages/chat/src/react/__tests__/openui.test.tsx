// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { openUI } from '../openui/index.js';

afterEach(cleanup);

it('renders a button and resolves images through the host once, including nested children', async () => {
  const { Screen, instructions } = await openUI.load();
  expect(instructions).not.toMatch(/\b(?:HtmlView|VideoEmbed)\(/i);
  const resolveImage = vi.fn(({ url }: { url: string }) => url === 'https://example.org/photo' ? '/approved' : null);
  const onAction = vi.fn();
  const onError = vi.fn();
  const source = [
    'root = Stack([photo, denied, prose, submit])',
    'photo = Image("ok", "https://example.org/photo")',
    'denied = Image("no", "https://example.org/blocked")',
    'prose = TextContent("![no](https://example.org/blocked)")',
    'submit = Button("Submit", @ToAssistant("Confirm"))',
  ].join('\n');
  render(<Screen source={source} streaming={false} onError={onError} onAction={onAction}
    host={{ colorScheme: 'dark', theme: { background: '#222' }, resolveImage }} />);
  fireEvent.click(await screen.findByText('Submit'));
  expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'send_to_assistant', message: 'Confirm' }));
  expect(screen.getAllByRole('img').map(image => image.getAttribute('src'))).toEqual(['/approved']);
  expect(onError).toHaveBeenLastCalledWith({ error: null });
}, 15000);

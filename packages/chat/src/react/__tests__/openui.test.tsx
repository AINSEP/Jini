// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageRow } from '../components/MessageRow.js';
import { ReplyContext } from '../components/ReplyScreen.js';
import { createScreenRegistry } from '../screens.js';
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

it('submits a saved form through the chat row as one ordinary user turn', async () => {
  const content = [
    'Before', '```screen openui@1',
    'root = Stack([survey])',
    'survey = Form("survey", buttons, [field])',
    'buttons = Buttons([submit])',
    'submit = Button("Submit", @ToAssistant("Save"))',
    'field = FormControl("City", city)',
    'city = Input("city", "Enter a city")',
    '```', 'After',
  ].join('\n');
  const send = vi.fn(async () => {});
  const registry = createScreenRegistry({ entries: [openUI] });
  const host = { colorScheme: 'light' as const, theme: {}, resolveImage: () => null };
  render(<ReplyContext.Provider value={{ host, send, registry, openLink: vi.fn() }}>
    <MessageRow message={{ id: 'reply', role: 'assistant', content, runStatus: 'succeeded' }} />
  </ReplyContext.Provider>);
  const field = await screen.findByPlaceholderText('Enter a city', {}, { timeout: 15000 });
  fireEvent.change(field, { target: { value: 'Paris' } });
  fireEvent.click(screen.getByText('Submit'));
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Save\n.*Paris/));
  expect(screen.getByText('After')).toBeTruthy();
}, 20000);

async function draw(source: string, host = {}) {
  const { Screen } = await openUI.load();
  return render(<Screen source={source} streaming={false} onAction={vi.fn()} onError={vi.fn()}
    host={{ colorScheme: 'light', theme: {}, ...host }} />);
}

it('admits web and host pictures by default and explains failed loads', async () => {
  await draw('root = Stack([a,b])\na = Image("web","https://example.org/a")\nb = Image("local","/media/b")');
  const pictures = await screen.findAllByRole('img');
  expect(pictures.map(p => p.getAttribute('src'))).toEqual(['https://example.org/a', '/media/b']);
  fireEvent.error(pictures[0]!);
  expect(screen.getByText('Image failed to load.')).toBeTruthy();
  expect(screen.getAllByRole('img')).toHaveLength(1);
});

it('explains blocked pictures even with a permissive host', async () => {
  await draw(['root = Stack([a,b,c,d])', 'a = Image("a","file:///a")', 'b = Image("b","javascript:abc")',
    'c = Image("c","data:text/html,abc")', 'd = Image("d","https://example.org/d")'].join('\n'),
    { resolveImage: ({ url }: { url: string }) => url.startsWith('https') ? 'file:///d' : url });
  expect(await screen.findAllByText('Image blocked.')).toHaveLength(4);
  expect(screen.queryByRole('img')).toBeNull();
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageRow } from '../components/MessageRow.js';
import { ReplyContext } from '../components/ReplyScreen.js';
import { createScreenRegistry } from '../screens.js';
import { afterEach, expect, it, vi } from 'vitest';
import { openUI } from '../openui/index.js';

// Finish loading the shared renderer before a timed render can outlive its cleanup.
const engine = await openUI.load();
const { Screen, instructions } = engine;
afterEach(cleanup);

it('loads the version advertised by the lazy entry', () => {
  expect(engine).toMatchObject({ id: openUI.id, version: openUI.version });
});

it('renders a button and resolves images through the host once, including nested children', async () => {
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

it('builds titled sandboxed YouTube players and controlled file videos', async () => {
  const id = 'aBcd-1234_x';
  const { container } = await draw(['root = Stack([a,b,c,d,e,f,g])',
    `a = YouTube("https://youtube.com/watch?v=${id}&autoplay=1","Watch")`,
    `b = YouTube("https://www.youtube.com/shorts/${id}","Short")`,
    `c = YouTube("https://youtu.be/${id}","Link")`,
    'd = Video("https://example.org/file.mp4")', 'e = Video("/media/clip")',
    'f = YouTube("https://youtu.be/bad","Invalid")', 'g = Video("file:///clip")'].join('\n'));
  expect(instructions).toContain('YouTube(url: string, title: string)');
  expect(instructions).toContain('Video(src: string)');
  await screen.findByTitle('Watch');
  const frames = [...container.querySelectorAll('iframe')];
  expect(frames.map(frame => frame.title)).toEqual(['Watch','Short','Link']);
  for (const frame of frames) {
    expect(frame.src).toBe('https://www.youtube-nocookie.com/embed/' + id);
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
    expect(frame.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(frame.classList.contains('jini-screen-player')).toBe(true);
    expect(frame.getAttribute('allow')).not.toBe('autoplay');
  }
  const videos = [...container.querySelectorAll('video')];
  expect(videos.map(video => video.getAttribute('src'))).toEqual(['https://example.org/file.mp4','/media/clip']);
  expect(videos.every(video => video.controls && !video.autoplay)).toBe(true);
});

it('keeps HTML and arbitrary frame sources out of screens', async () => {
  expect(instructions).not.toMatch(/^(?:Html\w*|IFrame|Frame|VideoEmbed)\(/imu);
  const { container } = await draw(['root = Stack([a,b,c,d])',
    'a = TextContent("<iframe src=\'https://example.org\'></iframe><aside>Example</aside>")',
    'b = YouTube("https://example.org/watch?v=aBcd-1234_x", "Other")',
    'c = HtmlView("<aside>Example</aside>")', 'd = IFrame("https://example.org")'].join('\n'));
  expect(container.querySelector('iframe, aside, object, embed')).toBeNull();
});

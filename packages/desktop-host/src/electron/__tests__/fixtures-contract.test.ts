import { describe, expect, it } from 'vitest';
import type { ElectronBrowserWindowLike } from '../electron-surfaces.js';
import { createFakeBrowserWindowFactory } from '../testing.js';

// The fakes moved to the published `../testing.js` entry, which keeps its script type private;
// derive it from the factory instead of widening that public surface.
type FakeWindowScript = NonNullable<Parameters<typeof createFakeBrowserWindowFactory>[1]>;

type NavigationWindow = ElectronBrowserWindowLike & {
  triggerBeforeRequest(url: string): { cancel: boolean };
  triggerWillNavigate(url: string): boolean;
};

describe('fake native window contracts used by render tests', () => {
  it.each([
    [{}, Buffer.from('png-bytes')],
    [{ pngResult: Buffer.from('custom PNG') }, Buffer.from('custom PNG')],
  ] satisfies Array<[FakeWindowScript, Buffer]>)('returns the scripted PNG or default bytes %j', async (script, expected) => {
    const f = createFakeBrowserWindowFactory({}, script);
    expect((await f.factory({}).webContents.capturePage({})).toPNG()).toEqual(expected);
  });

  it.each([
    [{}, Buffer.from('pdf-bytes')],
    [{ pdfResult: Buffer.from('custom PDF') }, Buffer.from('custom PDF')],
  ] satisfies Array<[FakeWindowScript, Buffer]>)('returns the scripted PDF or default bytes %j', async (script, expected) => {
    const f = createFakeBrowserWindowFactory({}, script);
    expect(await f.factory({}).webContents.printToPDF({})).toEqual(expected);
  });

  it('delivers load completion only to the registered completion listener', async () => {
    const f = createFakeBrowserWindowFactory({}), win = f.factory({}), received: unknown[] = [];
    win.webContents.once({ event: 'did-finish-load', listener: () => { received.push('loaded'); } });
    win.webContents.once({ event: 'did-fail-load', listener: args => { received.push(args); } });
    await win.loadURL({ url: 'https://site.example' });
    expect(received).toEqual(['loaded']);
  });

  it('keeps a scripted hanging load from delivering either native load event', async () => {
    const f = createFakeBrowserWindowFactory({}, { hang: true }), win = f.factory({}), received: unknown[] = [];
    win.webContents.once({ event: 'did-finish-load', listener: () => { received.push('loaded'); } });
    win.webContents.once({ event: 'did-fail-load', listener: args => { received.push(args); } });
    await win.loadURL({ url: 'https://site.example' });
    expect(received).toEqual([]);
    expect(win.isDestroyed()).toBe(false);
  });

  it('delivers native load error details only to the registered failure listener', async () => {
    const f = createFakeBrowserWindowFactory({}, { failLoad: { errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED' } });
    const win = f.factory({}), received: unknown[] = [];
    win.webContents.once({ event: 'did-finish-load', listener: () => { received.push('loaded'); } });
    win.webContents.once({ event: 'did-fail-load', listener: args => { received.push(args); } });
    await win.loadURL({ url: 'https://missing.example' });
    expect(received).toEqual([{ event: null, errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED' }]);
  });

  it('does not report a failed load as successful when no failure listener was registered', async () => {
    const f = createFakeBrowserWindowFactory({}, { failLoad: { errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED' } });
    const win = f.factory({}), received: string[] = [];
    win.webContents.once({ event: 'did-finish-load', listener: () => { received.push('loaded'); } });
    await win.loadURL({ url: 'https://missing.example' });
    expect(received).toEqual([]);
    expect(win.isDestroyed()).toBe(false);
  });

  it('permits requests before registration and observes cancellation and listener removal', () => {
    const f = createFakeBrowserWindowFactory({}), win = f.factory({}) as NavigationWindow;
    const seen: string[] = [];
    expect(win.triggerBeforeRequest('https://site.example')).toEqual({ cancel: false });
    expect(win.triggerWillNavigate('https://site.example')).toBe(false);
    win.webContents.session.webRequest.onBeforeRequest({ listener: ({ details, callback }) => {
      seen.push(details.url);
      callback({ cancel: details.url === 'https://blocked.example' });
    } });
    win.webContents.on({ event: 'will-navigate', listener: ({ event, url }) => {
      seen.push(url);
      if (url === 'https://blocked.example') event.preventDefault();
    } });
    expect(win.triggerBeforeRequest('https://blocked.example')).toEqual({ cancel: true });
    expect(win.triggerBeforeRequest('https://site.example')).toEqual({ cancel: false });
    expect(win.triggerWillNavigate('https://blocked.example')).toBe(true);
    expect(win.triggerWillNavigate('https://site.example')).toBe(false);
    expect(seen).toEqual(['https://blocked.example', 'https://site.example', 'https://blocked.example', 'https://site.example']);
    win.webContents.session.webRequest.onBeforeRequest({ listener: null });
    expect(win.triggerBeforeRequest('https://blocked.example')).toEqual({ cancel: false });
    expect(seen).toHaveLength(4);
  });
});

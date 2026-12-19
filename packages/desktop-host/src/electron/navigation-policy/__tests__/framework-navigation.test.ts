import { expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { installAppWindowNavigationPolicy, installRendererNavigationPolicy, installGuestWindowOpenPolicy } from '../index.js';
import type { ElectronNavigableContents, WindowOpenResponse } from '../index.js';

function webContents() {
  let popup: ((details: { url: string }) => WindowOpenResponse) | undefined;
  const emitter = new EventEmitter();
  const contents = {
    setWindowOpenHandler(handler: (details: { url: string }) => WindowOpenResponse) { popup = handler; },
    on: emitter.on.bind(emitter),
  } satisfies ElectronNavigableContents;
  const frameEvent = (name: 'will-frame-navigate' | 'will-redirect', url: string, isMainFrame: boolean) => {
    let prevented = false;
    emitter.emit(name, { url, isMainFrame, preventDefault() { prevented = true; } });
    return prevented;
  };
  return {
    contents,
    popup: (url: string) => popup?.({ url }),
    navigate(url: string) { let prevented = false; emitter.emit('will-navigate', { preventDefault() { prevented = true; } }, url); return prevented; },
    navigateWithDetails(url: string) { let prevented = false; emitter.emit('will-navigate', { url, preventDefault() { prevented = true; } }); return prevented; },
    frameNavigate: (url: string, isMainFrame = false) => frameEvent('will-frame-navigate', url, isMainFrame),
    redirect: (url: string, isMainFrame: boolean) => frameEvent('will-redirect', url, isMainFrame),
  };
}

it('admits only the configured custom origin and denies all popups in strict mode', () => {
  const native = webContents();
  const opened: string[] = [];
  installAppWindowNavigationPolicy({
    contents: native.contents, appOrigin: 'https://host.example',
    trustedCustomSchemeOrigin: 'app://shell', popupPolicy: 'deny',
    openExternal: ({ url }) => opened.push(url),
  });
  expect(native.navigate('app://shell/chat')).toBe(false);
  expect(native.redirect('app://shell/chat', true)).toBe(false);
  expect(native.navigate('app://other/chat')).toBe(true);
  expect(native.navigate('app://name@shell/chat')).toBe(true);
  expect(native.navigate('other://shell/chat')).toBe(true);
  expect(native.navigate('file://shell/chat')).toBe(true);
  expect(native.popup('app://shell/chat')).toEqual({ action: 'deny' });
  expect(native.popup('https://host.example/chat')).toEqual({ action: 'deny' });
  expect(native.popup('https://external.example/chat')).toEqual({ action: 'deny' });
  expect(opened).toEqual([]);
});

it('applies explicit custom origin admission and popup denial to renderer windows', () => {
  const native = webContents();
  installRendererNavigationPolicy({
    contents: native.contents, rendererFileUrl: 'file:///app/index.html',
    trustedCustomSchemeOrigin: 'app://shell', popupPolicy: 'deny',
    openExternal: () => { throw new Error('popups must never be handed off'); },
  });
  expect(native.navigate('file:///app/index.html?mode=1')).toBe(false);
  expect(native.navigate('app://shell/tool')).toBe(false);
  expect(native.navigate('app://untrusted/tool')).toBe(true);
  expect(native.popup('file:///app/index.html')).toEqual({ action: 'deny' });
  expect(native.popup('app://shell/tool')).toEqual({ action: 'deny' });
});

// REGRESSION: fails if contents.on returns to a one-object registration ABI.
it('registers native navigation and redirect callbacks and preserves the initial origin boundary', () => {
  const native = webContents();
  const opened: string[] = [];
  installAppWindowNavigationPolicy({ contents: native.contents, appOrigin: 'https://host.example', openExternal: ({ url }) => opened.push(url) });
  expect(native.popup('https://host.example/page')).toEqual({ action: 'allow' });
  expect(native.popup('https://host.example@evil.example/')).toEqual({ action: 'deny' });
  expect(native.navigate('https://host.example/page')).toBe(false);
  expect(native.navigate('https://evil.example/')).toBe(true);
  expect(native.redirect('https://elsewhere.example/', false)).toBe(false);
  expect(native.redirect('https://elsewhere.example/', true)).toBe(true);
  expect(native.navigate('file:///etc/passwd')).toBe(true);
  expect(opened).toEqual(['https://host.example@evil.example/', 'https://evil.example/', 'https://elsewhere.example/']);
});

it('allows cross-origin and data previews by default while handing off only main-frame navigation', () => {
  const native = webContents();
  const opened: string[] = [];
  installAppWindowNavigationPolicy({ contents: native.contents, appOrigin: 'https://host.example', openExternal: ({ url }) => opened.push(url) });
  expect(native.frameNavigate('https://host.example/frame')).toBe(false);
  expect(native.redirect('https://host.example/frame', false)).toBe(false);
  expect(native.frameNavigate('https://external.example/')).toBe(false);
  expect(native.redirect('https://external.example/', false)).toBe(false);
  expect(native.frameNavigate('data:text/html,preview')).toBe(false);
  expect(opened).toEqual([]);
  expect(native.frameNavigate('https://external.example/', true)).toBe(false);
  expect(native.navigateWithDetails('https://external.example/')).toBe(true);
  expect(opened).toEqual(['https://external.example/']);
});

it.each(['open', 'deny'] as const)('allows inline documents only as subframes in %s mode', (externalNavigation) => {
  const native = webContents();
  const opened: string[] = [];
  installRendererNavigationPolicy({
    contents: native.contents, rendererFileUrl: 'file:///app/index.html', externalNavigation,
    openExternal: ({ url }) => opened.push(url),
  });
  for (const url of ['about:srcdoc', 'about:blank', 'about:blank#preview']) {
    expect(native.frameNavigate(url)).toBe(false);
    expect(native.redirect(url, false)).toBe(false);
    expect(native.navigate(url)).toBe(true);
    expect(native.redirect(url, true)).toBe(true);
    expect(native.popup(url)).toEqual({ action: 'deny' });
  }
  expect(opened).toEqual([]);
});

it('denies external popups, navigation, redirects and same-origin sign-in without a handoff', () => {
  const native = webContents();
  const opened: string[] = [];
  const appOrigin = 'https://host.example';
  const foreign = 'https://external.example/';
  installAppWindowNavigationPolicy({
    contents: native.contents, appOrigin, externalNavigation: 'deny', openExternal: ({ url }) => opened.push(url),
    isExternalSignInUrl: ({ url }) => new URL(url).pathname === '/sign-in',
  });
  expect(native.popup(foreign)).toEqual({ action: 'deny' });
  expect(native.navigate(foreign)).toBe(true);
  expect(native.frameNavigate(foreign)).toBe(true);
  expect(native.redirect(foreign, true)).toBe(true);
  expect(native.redirect(foreign, false)).toBe(true);
  expect(native.frameNavigate('data:text/html,preview')).toBe(true);
  expect(native.frameNavigate('about:srcdoc-other')).toBe(true);
  expect(native.navigate(`${appOrigin}/sign-in`)).toBe(true);
  expect(native.navigate(`${appOrigin}/page`)).toBe(false);
  expect(opened).toEqual([]);
});

it('allows only the explicit dev-server origin including its scheme and port', () => {
  const native = webContents();
  const dev = 'http://localhost:5173';
  installRendererNavigationPolicy({
    contents: native.contents, rendererFileUrl: 'file:///app/index.html',
    externalNavigation: 'deny', devServerOrigin: dev,
  });
  expect(native.navigate('file:///app/index.html')).toBe(false);
  expect(native.popup(`${dev}/page`)).toEqual({ action: 'allow' });
  expect(native.navigate(`${dev}/page`)).toBe(false);
  expect(native.frameNavigate(`${dev}/frame`)).toBe(false);
  expect(native.redirect(`${dev}/frame`, false)).toBe(false);
  expect(native.redirect(`${dev}/page`, true)).toBe(false);
  for (const raw of ['http://localhost:5174/', 'https://localhost:5173/', 'http://127.0.0.1:5173/',
    'http://user@localhost:5173/', 'http://localhost:5173.evil.example/', `blob:${dev}/id`]) {
    expect(native.navigate(raw)).toBe(true);
    expect(native.frameNavigate(raw)).toBe(true);
  }
});

it('leaves development origins disabled by default and ignores invalid origin settings', () => {
  for (const devServerOrigin of [undefined, 'http://localhost:5173/path', 'http://user@localhost:5173', 'file:///']) {
    const native = webContents();
    installAppWindowNavigationPolicy({
      contents: native.contents, appOrigin: 'https://host.example', externalNavigation: 'deny', devServerOrigin,
    });
    expect(native.popup('http://localhost:5173/')).toEqual({ action: 'deny' });
    expect(native.navigate('http://localhost:5173/')).toBe(true);
    expect(native.frameNavigate('http://localhost:5173/')).toBe(true);
  }
});

// REGRESSION: fails if native setWindowOpenHandler receives an object rather than a callable.
it('supports the native popup-only guest surface and still denies when handoff throws', () => {
  const native = webContents();
  installGuestWindowOpenPolicy({ contents: { setWindowOpenHandler: native.contents.setWindowOpenHandler }, isSupervisedGuestUrl: () => false, openExternal: () => { throw new Error('OS unavailable'); } });
  expect(native.popup('https://external.example/')).toEqual({ action: 'deny' });
  expect(native.popup('javascript:alert(1)')).toEqual({ action: 'deny' });
});

// REGRESSION: fails if renderer navigation stops accepting native WebContents registrations.
it('retains exact renderer matching and blocks other file URLs with native callbacks', () => {
  const native = webContents();
  const opened: string[] = [];
  installRendererNavigationPolicy({ contents: native.contents, rendererFileUrl: 'file:///app/index.html', openExternal: ({ url }) => opened.push(url) });
  expect(native.navigate('file:///app/index.html?mode=1#page')).toBe(false);
  expect(native.navigate('file:///app/other.html')).toBe(true);
  expect(native.redirect('https://external.example/', true)).toBe(true);
  expect(opened).toEqual(['https://external.example/']);
});

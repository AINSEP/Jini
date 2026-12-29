// Executes the injected script in its own jsdom window. The native History methods are made to
// refuse every non-empty URL with SecurityError, as Chromium does in a sandboxed srcdoc frame.
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildSrcDoc } from '../srcdoc/build.js';

const RECORD = `<script>
  window.log = [];
  addEventListener('popstate', function(e){ log.push(['popstate', e.state, location.hash]); });
  addEventListener('hashchange', function(){ log.push(['hashchange', location.hash]); });
</script>`;

type TestWindow = Window & typeof globalThis;

function refuseUrls(window: TestWindow): void {
  for (const name of ['pushState', 'replaceState'] as const) {
    const native = window.History.prototype[name];
    window.History.prototype[name] = function (state: unknown, title: string, url?: string | URL | null) {
      if (url !== undefined && url !== null && String(url) !== '') {
        throw new window.DOMException('refused', 'SecurityError');
      }
      native.call(this, state, title);
    };
  }
}

function load(body = '', { opaque = true, head = '' } = {}) {
  const html = `<!doctype html><html><head>${head}</head><body>${RECORD}${body}</body></html>`;
  const errors: unknown[] = [];
  const virtualConsole = new VirtualConsole().on('jsdomError', (error) => errors.push(error));
  const { window } = new JSDOM(buildSrcDoc({ html }, { csp: false }), {
    url: 'https://app.example/start',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(created) {
      const target = created as unknown as TestWindow;
      // jsdom implements none of these three.
      target.structuredClone = structuredClone;
      target.scrollTo = () => {};
      target.Element.prototype.scrollIntoView = () => {};
      if (opaque) refuseUrls(target);
    },
  });
  const w = window as unknown as TestWindow & { log: unknown[][]; early: unknown };
  return { w, history: w.history, errors };
}

/** Lets queued traversals and the hashchange events they or a fragment change cause run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('injected history stand-in', () => {
  it('is in place before the previewed document runs its first script', () => {
    const { w, errors } = load('', {
      head: `<script>history.replaceState({ a: 1 }, '', '/home'); history.pushState({ a: 2 }, '', '#/next');
        window.early = [history.state, history.length, location.hash];</script>`,
    });
    expect(errors).toEqual([]);
    expect(w.early).toEqual([{ a: 2 }, 2, '#/next']);
  });

  it('keeps state and length for path URLs without touching the location or firing events', async () => {
    const { w, history } = load();
    history.replaceState({ n: 0 }, '', '/');
    history.pushState({ n: 1 }, '', '/one');
    history.pushState({ n: 2 }, '', 'two?q=1');
    await settle();
    expect([history.state, history.length, w.location.href]).toEqual([{ n: 2 }, 3, 'https://app.example/start']);
    history.replaceState({ n: 3 }, '', '/three');
    expect([history.state, history.length]).toEqual([{ n: 3 }, 3]);
    expect(w.log).toEqual([]);
  });

  it('mirrors the fragment into location.hash and fires no events for push or replace', async () => {
    const { w, history } = load();
    history.pushState(null, '', '#/a');
    expect(w.location.hash).toBe('#/a');
    history.replaceState(null, '', '/path#/b c');
    expect(w.location.hash).toBe('#/b%20c');
    history.pushState(null, '', '/no-fragment');
    expect(w.location.hash).toBe('');
    await settle();
    expect(w.log).toEqual([]);
  });

  it('traverses asynchronously with popstate, restored state, and hashchange only when the hash differs', async () => {
    const { w, history } = load();
    history.replaceState({ n: 0 }, '', '/');
    history.pushState({ n: 1 }, '', '/one');
    history.pushState({ n: 2 }, '', '#/two');
    history.back();
    expect(history.state).toEqual({ n: 2 });
    await settle();
    expect(history.state).toEqual({ n: 1 });
    history.back();
    await settle();
    expect(history.state).toEqual({ n: 0 });
    history.go(2);
    await settle();
    history.go(-2);
    await settle();
    history.forward();
    await settle();
    expect(w.log).toEqual([
      ['popstate', { n: 1 }, ''], ['hashchange', ''],
      ['popstate', { n: 0 }, ''],
      ['popstate', { n: 2 }, '#/two'], ['hashchange', '#/two'],
      ['popstate', { n: 0 }, ''], ['hashchange', ''],
      ['popstate', { n: 1 }, ''],
    ]);
  });

  it('ignores traversal past either end and drops forward entries on push', async () => {
    const { w, history } = load();
    history.pushState({ n: 1 }, '', '/one');
    history.forward();
    history.go(-5);
    await settle();
    expect([history.state, w.log]).toEqual([{ n: 1 }, []]);
    history.back();
    await settle();
    history.pushState({ n: 2 }, '', '/two');
    history.forward();
    await settle();
    expect([history.state, history.length]).toEqual([{ n: 2 }, 2]);
  });

  it('records an entry when the document itself changes the fragment', async () => {
    const { w, history } = load();
    history.pushState({ n: 1 }, '', '/one');
    w.location.hash = '#/own';
    await settle();
    expect([history.state, history.length, w.log.map(([type]) => type).sort()])
      .toEqual([null, 3, ['hashchange', 'popstate']]);
    history.back();
    await settle();
    expect([history.state, w.location.hash]).toEqual([{ n: 1 }, '']);
  });

  it('clones state on the way in and again on each traversal', async () => {
    const { history } = load();
    const state = { list: [1] };
    history.pushState(state, '', '/one');
    state.list.push(2);
    expect(history.state).toEqual({ list: [1] });
    (history.state as typeof state).list.push(3);
    history.pushState(null, '', '/two');
    history.back();
    await settle();
    expect(history.state).toEqual({ list: [1] });
  });

  it('keeps the current fragment when the URL is omitted or empty', () => {
    const { w, history } = load();
    history.pushState(null, '', '#/keep');
    history.pushState({ n: 1 }, '');
    history.replaceState({ n: 2 }, '', '');
    expect([history.state, history.length, w.location.hash]).toEqual([{ n: 2 }, 3, '#/keep']);
  });

  it('still throws for a URL that cannot be parsed, and records nothing', () => {
    const { history } = load();
    const rejected = expect.objectContaining({ name: 'SecurityError' });
    expect(() => history.pushState(null, '', 'http://[')).toThrow(rejected);
    expect(history.length).toBe(1);
    history.pushState(null, '', '/one');
    expect(() => history.pushState(null, '', 'http://[')).toThrow(rejected);
    expect(history.length).toBe(2);
  });

  it('leaves the native API in charge where it accepts the URL', async () => {
    const { w, history, errors } = load('', { opaque: false });
    history.pushState({ n: 1 }, '', '/one?q=1');
    expect([w.location.href, history.state, history.length]).toEqual(['https://app.example/one?q=1', { n: 1 }, 2]);
    const traversed = new Promise<void>((resolve) => {
      w.addEventListener('popstate', () => resolve(), { once: true });
    });
    history.back();
    await traversed;
    expect(w.location.href).toBe('https://app.example/start');
    expect(errors).toEqual([]);
  });

  it('lets the anchor handler clear and set the fragment', async () => {
    const { w, history, errors } = load('<a id="top" href="#">top</a><a id="s" href="#sec">s</a><div id="sec"></div>');
    w.document.getElementById('s')!.click();
    await settle();
    w.document.getElementById('top')!.click();
    await settle();
    expect(errors).toEqual([]);
    expect([w.location.hash, history.length]).toEqual(['', 2]);
  });
});

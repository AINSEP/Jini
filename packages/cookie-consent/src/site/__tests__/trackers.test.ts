import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { heldScripts } from '../../client/held-scripts.js';
import { effective } from '../../contracts/policy.js';
import { prepareConsentHtml } from '../managed-html.js';
import { KNOWN_TRACKERS, matchKnownTracker } from '../trackers.js';

it('matches dedicated tracker hosts at DNS label boundaries and excludes shared hosts', () => {
  expect(KNOWN_TRACKERS).toHaveLength(27);
  expect(matchKnownTracker({ host: 'WWW.Google-Analytics.COM.' })).toEqual({
    host: 'google-analytics.com', vendor: 'Google Analytics', category: 'analytics',
  });
  expect(matchKnownTracker({ host: 'bat.bing.com' })).toEqual({
    host: 'bat.bing.com', vendor: 'Microsoft Advertising', category: 'marketing',
  });
  for (const host of ['s.pinimg.com', 'c.bing.com', 'bing.com', 'notgoogle-analytics.com', 'google-analytics.com.example.test']) {
    expect(matchKnownTracker({ host })).toBeUndefined();
  }
});

it.each([
  { html: '<form action="/contact"></form>', scripts: [], held: true },
  { html: '<script type="text/plain" data-consent-category="functional" data-src="/plugin.js"></script>', scripts: [], held: true },
  { html: '', scripts: [{ src: '/stats.js', consent: ['analytics'] as const }], held: true },
  { html: '<iframe data-src="https://www.youtube-nocookie.com/embed/abc" data-jini-consent=\'["functional"]\'></iframe>', scripts: [], held: true },
  { html: '<script src="https://bat.bing.com/bat.js"></script>', scripts: [], held: true },
  { html: '<p>Clean</p>', scripts: [{ src: '/base.js', consent: ['necessary'] as const }], held: false },
])('reports held items from markup and declarations for $html $scripts', ({ html, scripts, held }) => {
  expect(prepareConsentHtml({ html, scripts }).hasHeldItems).toBe(held);
});

it('holds whole inline and external tracking elements while preserving authored script bytes', () => {
  const theme = '<script>window.theme = "café";</script>';
  const external = "<SCRIPT SRC='//bat.bing.com/bat.js' defer integrity='sha256-abc'></SCRIPT>";
  const inline = '<script nonce="abc">\r\n  fbq(\'init\', \'123\');\r\n</script>';
  const shared = '<script src="https://s.pinimg.com/theme.js"></script>';
  const data = '<script type="application/json">{"url":"https://www.clarity.ms/tag"}</script>';
  const output = prepareConsentHtml({ html: theme + external + inline + shared + data });
  expect(output).toEqual({
    html: theme + '<template data-jini-held-script="marketing">' + external + '</template>'
      + '<template data-jini-held-script="marketing">' + inline + '</template>' + shared + data,
    trackers: [
      { host: 'bat.bing.com', vendor: 'Microsoft Advertising', category: 'marketing', decision: 'ask' },
      { host: 'connect.facebook.net', vendor: 'Meta Pixel', category: 'marketing', decision: 'ask' },
    ],
    hasHeldItems: true,
  });
});

it('keeps a managed video inert and recognizes it on a second preparation pass', () => {
  const html = '<p>Video</p><iframe src="https://www.youtube-nocookie.com/embed/abc?start=2&amp;rel=0" title="Video" allowfullscreen></iframe>';
  const prepared = {
    html: '<p>Video</p><iframe title="Video" allowfullscreen="" data-src="https://www.youtube-nocookie.com/embed/abc?start=2&amp;rel=0" data-jini-consent=\'["functional"]\'></iframe>',
    trackers: [], hasHeldItems: true,
  };
  expect(prepareConsentHtml({ html })).toEqual(prepared);
  expect(prepareConsentHtml({ html: prepared.html })).toEqual(prepared);
  expect(prepareConsentHtml({ html: '<script src="/theme.js"></script>' })).toEqual({
    html: '<script src="/theme.js"></script>', trackers: [], hasHeldItems: false,
  });
});

it('keeps a plugin-held known tracker out of the legacy opt-out loader', () => {
  const plugin = "<script type='text/plain' data-consent-category='functional' data-src='https://bat.bing.com/bat.js'></script>";
  expect(prepareConsentHtml({ html: plugin }).html).toBe(
    '<template data-jini-held-script="marketing functional">' + plugin + '</template>',
  );
});

it('runs an inline tracker once after an affirmative choice and reloads on withdrawal', () => {
  const script = '<script nonce="example">document.body.dataset.ran = "once"; /* https://www.clarity.ms/tag */</script>';
  const { html } = prepareConsentHtml({ html: '<body>' + script + '</body>' });
  const dom = new JSDOM(html, { runScripts: 'dangerously' });
  const reload = vi.fn();
  try {
    const doc = dom.window.document;
    const reconcile = heldScripts({ doc, reload });
    const pending = effective({ stored: null, policy: '1', region: 'opt-out', gpc: false, nowMs: 100 });
    reconcile(pending);
    expect(doc.body.dataset.ran).toBeUndefined();
    expect(doc.querySelectorAll('template[data-jini-held-script]')).toHaveLength(1);
    const granted = { ...pending, status: 'set', action: 'accept' } as const;
    reconcile(granted);
    reconcile(granted);
    expect(doc.body.dataset.ran).toBe('once');
    expect([...doc.scripts].map(node => node.outerHTML)).toEqual([script]);
    expect(reload.mock.calls).toEqual([]);
    reconcile({ ...granted, action: 'withdraw' });
    expect(doc.scripts).toHaveLength(0);
    expect(reload.mock.calls).toEqual([[]]);
  } finally { dom.window.close(); }
});

it('does not arm a clean site from a removed plugin tag', () => {
  const html = '<script type="text/plain" data-consent-category="analytics" data-src="//bat.bing.com/tag"></script>';
  const result = prepareConsentHtml({ html, trackerPolicy: {
    version: 1, hosts: { 'bat.bing.com': { category: 'marketing', decision: 'remove' } },
  } });
  expect([result.html, result.hasHeldItems]).toEqual(['', false]);
});

it('classifies a replay bootstrap that supplies the protocol separately', () => {
  const script = '<script>window["_fs_script"]="edge.fullstory.com/s/fs.js";</script>';
  expect(prepareConsentHtml({ html: script })).toEqual({
    html: '<template data-jini-held-script="analytics">' + script + '</template>',
    trackers: [{ host: 'edge.fullstory.com', vendor: 'FullStory', category: 'analytics', decision: 'ask' }],
    hasHeldItems: true,
  });
});

it('resolves every dedicated host and its subdomains to its catalog entry', () => {
  expect(new Set(KNOWN_TRACKERS.map(entry => entry.host)).size).toBe(27);
  for (const entry of KNOWN_TRACKERS) {
    expect(matchKnownTracker({ host: entry.host })).toEqual(entry);
    expect(matchKnownTracker({ host: 'sub.' + entry.host })).toEqual(entry);
  }
});

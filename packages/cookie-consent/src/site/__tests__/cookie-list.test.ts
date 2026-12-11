import { expect, it } from 'vitest';
import { buildConsentCookieList, renderConsentCookieList } from '../cookie-list.js';

it('lists inventory cookies, trackers and optional scripts with no duplicate or removed hosts', () => {
  const entries = buildConsentCookieList({
    cookies: [{ name: 'preferences', category: 'necessary', purpose: 'Remembers cookie choices.' }],
    trackers: [
      { host: 'bat.bing.com', vendor: 'Microsoft Advertising', category: 'marketing', decision: 'ask' },
      { host: 'www.clarity.ms', vendor: 'Microsoft Clarity', category: 'analytics', decision: 'remove' },
    ],
    declarations: [
      { src: 'https://user:private@cdn.example.test/app.js?token=secret#hidden', consent: ['functional'] },
      { src: 'https://cdn.example.test/app.js?token=other', consent: ['analytics'] },
      { src: 'https://bat.bing.com/bat.js', consent: ['marketing'] },
      { src: 'https://www.clarity.ms/tag', consent: ['analytics'] },
      { src: '/base.js' },
    ],
  });
  expect(entries).toEqual([
    { kind: 'cookie', name: 'preferences', host: null, categories: ['necessary'], purpose: 'Remembers cookie choices.' },
    { kind: 'tracker', name: 'Microsoft Advertising', host: 'bat.bing.com', categories: ['marketing'], purpose: null },
    { kind: 'script', name: '/app.js', host: 'cdn.example.test', categories: ['functional', 'analytics'], purpose: null },
  ]);
});

it('renders exact privacy table markup and escapes inventory text in HTML and Markdown', () => {
  const entries = buildConsentCookieList({ cookies: [
    { name: 'choice|name', category: 'necessary', host: 'site.example', purpose: '<em>Required</em>' },
  ] });
  expect(renderConsentCookieList({ entries, format: 'html' })).toBe(
    '<table><thead><tr><th>Name</th><th>Type</th><th>Host</th><th>Category</th><th>Purpose</th></tr></thead><tbody>'
    + '<tr><td>choice|name</td><td>cookie</td><td>site.example</td><td>necessary</td><td>&lt;em&gt;Required&lt;/em&gt;</td></tr></tbody></table>',
  );
  expect(renderConsentCookieList({ entries, format: 'markdown' })).toBe([
    '| Name | Type | Host | Category | Purpose |', '| --- | --- | --- | --- | --- |',
    '| choice\\|name | cookie | site.example | necessary | &lt;em&gt;Required&lt;/em&gt; |',
  ].join('\n'));
  expect(buildConsentCookieList({})).toEqual([]);
  expect(renderConsentCookieList({ entries: [], format: 'html' })).toBe('');
  expect(renderConsentCookieList({ entries: [], format: 'markdown' })).toBe('');
});

it('combines tracker and declaration purposes without duplicating a disclosure', () => {
  const host = 'metrics.example';
  const entries = buildConsentCookieList({
    trackers: [{ host, vendor: null, category: 'analytics', decision: 'ask' }],
    declarations: [{ src: 'https://metrics.example/init.js', consent: ['marketing', 'analytics'] }],
  });
  expect(entries).toEqual([
    { kind: 'tracker', name: host, host, categories: ['analytics', 'marketing'], purpose: null },
  ]);
});

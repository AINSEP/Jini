import { JSDOM } from 'jsdom';
import { describe, expect, test } from 'vitest';
import { installFeatures } from '../../client/features.js';
import { pageConsentFindings } from '../hold-trackers.js';
import { cookieList, cookieListHtml } from '../cookie-list.js';

const updatedAt = Date.UTC(2026, 0, 2, 23, 30);
const rows = (html: string) => [...new JSDOM(html).window.document.querySelectorAll('tbody tr')]
  .map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));

describe('cookieListHtml', () => {
  test('a site with nothing held lists only the choice cookie', () => {
    expect(rows(cookieListHtml({ config: {}, updatedAt }))).toEqual([['jini_choices', 'Necessary', 'Always']]);
  });

  test('lists held, chosen and declared services with when each one loads, and leaves out removed ones', () => {
    const html = cookieListHtml({
      config: {
        hostChoices: { 'clarity.ms': { choice: 'keep' }, 'hotjar.com': { choice: 'remove' }, 'js.driftt.com': { choice: 'ask', category: 'marketing' } },
        scripts: [{ src: 'https://cdn.example/<a>.js', consent: ['functional', 'analytics'] }, { src: '/theme.js' }],
      },
      updatedAt,
    }, { held: [{ host: 'connect.facebook.net' }, { host: 'facebook.com' }, { host: 'hotjar.com' }] });
    expect(rows(html)).toEqual([
      ['jini_choices', 'Necessary', 'Always'],
      ['Meta Pixel', 'Marketing', 'After you allow it'],
      ['Microsoft Clarity', 'Analytics', 'Always'],
      ['Drift chat', 'Marketing', 'After you allow it'],
      ['cdn.example', 'Functional, Analytics', 'After you allow it'],
      ['/theme.js', 'Necessary', 'Always'],
    ]);
  });

  test('owner copy is escaped and the date keeps the exact instant', () => {
    const html = cookieListHtml({ config: {}, updatedAt }, { copy: { heading: '<Cookies>' } });
    expect(html).toContain('<h2>&lt;Cookies&gt;</h2>');
    expect(html).toContain('<time data-jini-consent-date datetime="2026-01-02T23:30:00.000Z">2026-01-02</time>');
  });

  test('the loaded client rewrites the date for the viewer', () => {
    const doc = new JSDOM(`${cookieListHtml({ config: {}, updatedAt })}<time datetime="2020-01-01">as authored</time>`).window.document;
    const api = { subscribe: () => () => {}, get: () => ({ allowed: {} }), allows: () => false, plugins: { registerPlugin: () => {}, defineSlot: () => {}, subscribe: () => {}, list: () => [] } };
    installFeatures({ api: api as never, doc, config: { banner: 'off' } as never, reload: () => {} });
    expect([...doc.querySelectorAll('time')].map(node => node.textContent)).toEqual([new Date(updatedAt).toLocaleDateString(), 'as authored']);
  });
});

test('structured services group observed hosts by purpose and omit removed services', () => {
  const html = '<script src="//connect.facebook.net/pixel.js"></script><img src="//facebook.com/tr"><script src="//bat.bing.com/bat.js"></script>';
  const findings = pageConsentFindings({ html }, { choices: { 'bat.bing.com': { choice: 'remove' } } });
  expect(cookieList({ findings: [...findings, ...findings] })).toEqual([
    expect.objectContaining({ category: 'necessary', purpose: expect.stringContaining('jini_choices') }),
    { vendor: 'Meta', category: 'marketing', purpose: 'Measure campaign conversions', hosts: ['connect.facebook.net', 'facebook.com'] },
  ]);
});

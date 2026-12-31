import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { describe, expect, it } from 'vitest';
import { holdTrackerTags, pageConsentFindings, prepareConsentPage } from '../hold-trackers.js';

type Node = DefaultTreeAdapterMap['childNode'];

const GTM = `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-TEST');</script>`;
const GTM_NOSCRIPT = `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-TEST" height="0" width="0"></iframe></noscript>`;
const PIXEL = `<script>!function(f,b,e,v,n,t,s){n=f.fbq=function(){n.queue.push(arguments)};n.queue=[];t=b.createElement(e);t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','1');</script>`;
const PIXEL_NOSCRIPT = `<noscript><img height="1" width="1" src="https://www.facebook.com/tr?id=1&ev=PageView"/></noscript>`;
const HOTJAR = `<script>(function(h,o,t,j,a,r){h.hj=h.hj||function(){(h.hj.q=h.hj.q||[]).push(arguments)};a=o.head;r=o.createElement('script');r.src=t+1+j;a.appendChild(r);})(window,document,'https://static.hotjar.com/c/hotjar-','.js?sv=');</script>`;
const CLARITY = `<script type="text/javascript">(function(c,l,a,r,i){var t=l.createElement(r);t.src="https://www.clarity.ms/tag/"+i;l.head.appendChild(t);})(window,document,"clarity","script","abc");</script>`;
const TIKTOK = `<script>!function(w,d){var s=d.createElement('script');s.src='https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=1';d.head.appendChild(s)}(window,document);</script>`;
const GTAG = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>`;
const UET = `<script src="//bat.bing.com/bat.js" async></script>`;
const LINKEDIN = `<script type="text/javascript" src="https://snap.licdn.com/li.lms-analytics/insight.min.js"></script>`;
const CHAT = `<script defer src="https://widget.intercom.io/widget/abc"></script>`;
const PRELOAD = `<link rel="preload" as="script" href="https://www.googletagmanager.com/gtag/js?id=G-TEST">`;

const MENU = `<script>document.querySelector('.menu')?.addEventListener('click',  () => { /* track nothing: see hotjar.com */ })</script>`;
const APP = `<script src="/theme/app.js" defer></script>`;
const STYLE = `<style>.menu{color:red}</style>`;
const LINKS = `<a href="https://www.facebook.com/our-page">Follow</a> <a href="https://snap.licdn.com/">x</a>`;
const DATA = `<script type="application/ld+json">{"url":"https://www.clarity.ms/tag/x"}</script>`;

const themes = [
  { name: 'harbor', tags: [GTM, GTM_NOSCRIPT], own: [MENU, STYLE],
    html: `<!doctype html>\n<html><head>\n  ${STYLE}\n  ${GTM}\n</head><body>\n${GTM_NOSCRIPT}\n<nav class=menu>Menu</nav>\n${MENU}\n</body></html>\n` },
  { name: 'orchard', tags: [PIXEL, PIXEL_NOSCRIPT, HOTJAR, CLARITY, TIKTOK], own: [APP, MENU, LINKS, DATA],
    html: `<!DOCTYPE html><html><head>${PIXEL}\n${PIXEL_NOSCRIPT}\n${HOTJAR}${APP}</head>\n<body>${LINKS}${CLARITY}\r\n${TIKTOK}${DATA}${MENU}</body></html>` },
  { name: 'lantern', tags: [PRELOAD, GTAG, UET, LINKEDIN, CHAT], own: [APP, STYLE],
    html: `<head>${PRELOAD}${GTAG}${STYLE}</head><body>${UET}<p>café — 🎈</p>${LINKEDIN}${APP}${CHAT}</body>` },
];

const TRACKER = /googletagmanager\.com|connect\.facebook\.net|facebook\.com\/tr|static\.hotjar\.com\/c|clarity\.ms\/tag|analytics\.tiktok\.com|bat\.bing\.com|snap\.licdn\.com\/li|widget\.intercom\.io/;

/** Everything a browser would fetch or run now: template content is inert and is not visited. */
function liveRequests(html: string): string[] {
  const found: string[] = [];
  const nodes: Node[] = [...parse(html).childNodes];
  while (nodes.length) {
    const node = nodes.pop()!;
    if (!('tagName' in node) || node.tagName === 'template') continue;
    const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]));
    if (node.tagName !== 'a') found.push(attrs.get('src') ?? '', attrs.get('href') ?? '');
    const text = node.childNodes.map(child => 'value' in child ? child.value : '').join('');
    if (node.tagName === 'noscript' || node.tagName === 'script' && attrs.get('type') !== 'application/ld+json') found.push(text);
    nodes.push(...node.childNodes);
  }
  return found.filter(value => TRACKER.test(value));
}

const unwrap = (html: string) => html.replace(/<template data-jini-consent-resource data-category="[a-z]*">([\s\S]*?)<\/template>/g, '$1');

describe.each(themes)('made-up theme $name with every category denied', ({ html, tags, own }) => {
  const result = holdTrackerTags({ html });

  it('requests no known tracker before consent', () => {
    expect(liveRequests(result.html)).toEqual([]);
    expect(result.held).toHaveLength(tags.length);
  });

  it('holds each tag whole and leaves every authored byte unchanged', () => {
    for (const tag of tags) expect(result.html).toContain(`">${tag}</template>`);
    for (const fragment of own) expect(result.html).toContain(fragment);
    expect(unwrap(result.html)).toBe(html);
  });
});

describe('holdTrackerTags', () => {
  it('leaves a theme comment with a loader URL alone', () => {
    const html = '<script>/* https://static.hotjar.com/c/example.js */ window.menu = true</script>';
    expect(holdTrackerTags({ html }).html).toBe(html);
  });

  it('holds executable script types with whitespace', () => {
    expect(holdTrackerTags({ html: '<script type=" text/javascript " src="//bat.bing.com/bat.js"></script>' }).held).toHaveLength(1);
  });

  it('honors removal anywhere in a combined tag', () => {
    const html = '<script>load("//bat.bing.com/bat.js");load("//static.hotjar.com/c/example.js")</script>';
    const result = holdTrackerTags({ html }, { choices: { 'hotjar.com': { choice: 'remove' } } });
    expect(result.html).toContain('data-category=""');
  });

  it('returns a clean page untouched', () => {
    const html = `<html><head>${APP}${STYLE}</head><body>${MENU}${LINKS}${DATA}</body></html>`;
    expect(holdTrackerTags({ html })).toEqual({ html, held: [] });
  });

  it('holds by category, and follows the owner choice for a host', () => {
    expect(holdTrackerTags({ html: UET }).html).toBe(`<template data-jini-consent-resource data-category="marketing">${UET}</template>`);
    expect(holdTrackerTags({ html: UET }, { choices: { 'bat.bing.com': { choice: 'keep' } } })).toEqual({ html: UET, held: [] });
    expect(holdTrackerTags({ html: UET }, { choices: { 'bat.bing.com': { choice: 'ask', category: 'analytics' } } }).html)
      .toContain('data-category="analytics"');
    const removed = holdTrackerTags({ html: UET }, { choices: { 'bat.bing.com': { choice: 'remove' } } });
    expect(removed.html).toBe(`<template data-jini-consent-resource data-category="">${UET}</template>`);
    expect(removed.held).toEqual([]);
  });

  it('leaves already inert markup alone', () => {
    const html = `<template>${GTAG}</template><script type="text/plain" data-consent-category="analytics" src="https://www.googletagmanager.com/gtag/js"></script>`;
    expect(holdTrackerTags({ html })).toEqual({ html, held: [] });
  });

  it('does not treat a shared host alone as a tracker', () => {
    const html = '<img src="https://s.pinimg.com/photo.jpg"><img src="https://c.bing.com/c.gif">';
    expect(holdTrackerTags({ html })).toEqual({ html, held: [] });
  });
});

it('reports kept, removed and held sources without exposing page code or queries', () => {
  const html = holdTrackerTags({ html: GTM + UET }).html;
  const findings = pageConsentFindings({ html, scripts: [{ src: 'https://static.hotjar.com/c/example.js' }],
    pluginScripts: [{ src: 'https://stats.example/app.js', consent: ['analytics'] }] },
  { choices: { 'googletagmanager.com': { choice: 'keep' }, 'bat.bing.com': { choice: 'remove' } } });
  expect(findings.map(f => [f.vendor, f.source, f.decision])).toEqual([
    ['Google', 'inline', 'keep'], ['Microsoft', 'script', 'remove'], ['Hotjar', 'declared', 'ask'], ['stats.example', 'plugin', 'ask'],
  ]);
  expect(JSON.stringify(findings)).not.toContain('GTM-TEST');
});

it('arms only for pending resources unless the owner chose on or off', () => {
  const clean = { html: MENU + APP };
  expect(prepareConsentPage(clean).enabled).toBe(false);
  expect(prepareConsentPage({ ...clean, config: { enabled: true } }).enabled).toBe(true);
  expect(prepareConsentPage({ html: GTM }).enabled).toBe(true);
  expect(prepareConsentPage({ html: GTM, config: { enabled: false } })).toMatchObject({
    enabled: false, reason: 'Tracking is paused until you choose Keep or turn the banner on.', html: expect.stringContaining('<template'),
  });
  expect(prepareConsentPage({ html: UET, config: { enabled: false, hostChoices: { 'bat.bing.com': { choice: 'keep' } } } }))
    .toMatchObject({ hasHeldItems: false, html: UET, reason: undefined });
  expect(prepareConsentPage({ html: '<template data-jini-consent-resource data-category="marketing"><iframe></iframe></template>' }).enabled).toBe(true);
  expect(prepareConsentPage({ html: '<iframe data-src="/form" data-jini-consent="[&quot;functional&quot;]"></iframe>' }).enabled).toBe(true);
  expect(prepareConsentPage({ ...clean, scripts: [{ src: '/stats.js', consent: ['analytics'] }] }).enabled).toBe(true);
});

it('uses the tracker name for inventories built from existing tracker declarations', () => {
  const trackers = [{ host: 'metrics.example', name: 'Site metrics', category: 'analytics' as const }];
  const html = '<script src="https://metrics.example/count"></script>';
  expect(pageConsentFindings({ html }, { trackers })).toEqual([
    { host: 'metrics.example', vendor: 'Site metrics', purpose: 'Site metrics', category: 'analytics', source: 'script', decision: 'ask' },
  ]);
});

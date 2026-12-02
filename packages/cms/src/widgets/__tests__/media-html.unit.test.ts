import { describe, expect, it, vi } from 'vitest';
import { renderMediaRawHtml, sanitizePageHtml, type MediaHtmlEvent } from '../html/media-html.js';

const renderPhoto = ({ props }: { props: Record<string, unknown> }): string => props.slug === 'photo' ? '<img src="/photo" alt="Library">' : '';
const media = { photo: { slug: 'photo' } };

describe('media-html diagnostics reach the injected report, never a console', () => {
  it('reports the sanitizer drops, then each kind mismatch and unknown slug, in visit order', () => {
    const events: MediaHtmlEvent[] = [];
    const html = '<script>x()</script><p>{{media:ghost}}</p><video data-media-slug="photo"></video><b>kept</b>';
    const output = renderMediaRawHtml({ html, media, renderMedia: renderPhoto }, { report: event => events.push(event) });
    expect(output).toBe('<b>kept</b>');
    expect(events.map(event => [event.code, JSON.parse(event.detail)])).toEqual([
      ['raw-html-dropped', { script: 1 }],
      ['media-kind-mismatch', { slug: 'photo', tag: 'video', mediaTag: 'img' }],
      ['unknown-media-slug', { slug: 'ghost' }],
    ]);
  });

  it('is silent without a report and returns the same markup', () => {
    const html = '<script>x()</script><p>{{media:ghost}}</p><video data-media-slug="photo"></video><b>kept</b>';
    expect(renderMediaRawHtml({ html, media, renderMedia: renderPhoto })).toBe('<b>kept</b>');
  });

  it('reports one drop event per sanitizing call and none when nothing is dropped', () => {
    const events: MediaHtmlEvent[] = [];
    const report = (event: MediaHtmlEvent): void => { events.push(event); };
    expect(sanitizePageHtml({ html: '<iframe src="https://x.example/"></iframe><i>ok</i>' }, { report })).toBe('<i>ok</i>');
    expect(sanitizePageHtml({ html: '<i>ok</i><!-- note -->' }, { report })).toBe('<i>ok</i>');
    expect(events).toEqual([{ code: 'raw-html-dropped', detail: '{"iframe":1}' }]);
  });

  it('keeps an authored stylesheet byte for byte and drops one the stylesheet policy refuses', () => {
    const events: MediaHtmlEvent[] = [];
    const kept = '<style>.card::before { content: "\\2192"; color: red; }</style><p>ok</p>';
    expect(sanitizePageHtml({ html: kept }, { report: event => events.push(event) })).toBe(kept);
    expect(events).toEqual([]);
    expect(sanitizePageHtml({ html: '<style>.x { background: url(javascript:alert(1)); }</style><p>ok</p>' }, { report: event => events.push(event) }))
      .toBe('<p>ok</p>');
    expect(events).toEqual([{ code: 'raw-html-dropped', detail: '{"style":1}' }]);
  });

  it('a custom reportDrops replaces the event for drops', () => {
    const events: MediaHtmlEvent[] = [];
    const drops: Record<string, number>[] = [];
    sanitizePageHtml({ html: '<script>a()</script>' }, { report: event => events.push(event), reportDrops: ({ dropped }) => drops.push(dropped) });
    expect(drops).toEqual([{ script: 1 }]);
    expect(events).toEqual([]);
  });

  it('parses a malformed fragment and resolves the media in it', () => {
    const html = '<p>open <b>bold <img data-media-slug="photo"></i> tail';
    expect(renderMediaRawHtml({ html, media, renderMedia: renderPhoto })).toBe('<p>open <b>bold <img data-media-slug="photo" src="/photo" alt="Library"> tail</b></p>');
  });

  it('keeps valid responsive sources and drops the entire srcset when a candidate is empty, malformed, or not HTTP(S)', () => {
    const html = '<img alt="valid" srcset="/small.jpg 1x, https://example.test/large.jpg 2x">' +
      '<img alt="empty" srcset="">' +
      '<img alt="malformed" srcset="https://[bad]/photo.jpg 1x">' +
      '<img alt="unsupported" srcset="/small.jpg 1x, ftp://example.test/large.jpg 2x">';
    const events: MediaHtmlEvent[] = [];
    expect(sanitizePageHtml({ html }, { report: event => events.push(event) })).toBe(
      '<img alt="valid" srcset="/small.jpg 1x, https://example.test/large.jpg 2x">' +
      '<img alt="empty"><img alt="malformed"><img alt="unsupported">',
    );
    expect(events).toEqual([{ code: 'raw-html-dropped', detail: '{"img@srcset":3}' }]);
  });

  it('bounds nesting inside templates while preserving markup which fits the limit', () => {
    const admitted = '<template>' + '<div>'.repeat(126);
    const closing = '</div>'.repeat(126) + '</template>';
    const html = admitted + '<b>retained<em>over depth</em></b>' + closing;
    const events: MediaHtmlEvent[] = [];
    expect(sanitizePageHtml({ html }, { report: event => events.push(event) })).toBe(admitted + '<b>retained</b>' + closing);
    expect(events).toEqual([{ code: 'raw-html-dropped', detail: '{"em":1}' }]);
  });

  it('preserves SVG geometry and removes namespaced links', () => {
    const html = '<svg viewBox="0 0 8 8"><path d="M 0 0 L 8 8" xlink:href="/unused.svg" /></svg>';
    const events: MediaHtmlEvent[] = [];
    expect(sanitizePageHtml({ html }, { report: event => events.push(event) })).toBe('<svg viewBox="0 0 8 8"><path d="M 0 0 L 8 8"></path></svg>');
    expect(events).toEqual([{ code: 'raw-html-dropped', detail: '{"path@xlink:href":1}' }]);
  });

  it('resolves repeated media tokens once and chooses a canonical media element after text and unrelated markup', () => {
    const renderMedia = vi.fn(() => 'prefix<div>not media</div><img src="/canonical-photo" alt="Library">');
    const output = renderMediaRawHtml({ html: '<p>{{media:photo}} {{media:photo}}</p><a href="{{media:photo}}">Photo</a>', media, renderMedia });
    expect(output).toBe('<p>/canonical-photo /canonical-photo</p><a href="/canonical-photo">Photo</a>');
    expect(renderMedia.mock.calls).toEqual([[{ props: { slug: 'photo', galleryResponsive: true } }]]);
    expect(media).toEqual({ photo: { slug: 'photo' } });
  });

  it('drops tokens whose canonical media has no src, including a top-level text token', () => {
    const renderMedia = vi.fn(() => '<img alt="No source">');
    const issues: { slug: string }[] = [];
    const output = renderMediaRawHtml({ html: '<p>{{media:photo}}</p>{{media:photo}}<b>kept</b>', media, renderMedia }, {
      reportIssue: required => issues.push(required),
    });
    expect(output).toBe('<b>kept</b>');
    expect(renderMedia.mock.calls).toEqual([[{ props: { slug: 'photo', galleryResponsive: true } }]]);
    expect(issues).toEqual([]);
  });

  it('reports an unresolved rendered asset once and drops every attribute and source that names it', () => {
    const renderMedia = vi.fn(() => '<span>not a playable asset</span>');
    const issues: { slug: string }[] = [];
    const events: MediaHtmlEvent[] = [];
    const output = renderMediaRawHtml({
      html: '<a href="{{media:photo}}">broken link</a><img data-media-slug="photo"><i>kept</i>', media, renderMedia,
    }, { reportIssue: required => issues.push(required), report: event => events.push(event) });
    expect(output).toBe('<i>kept</i>');
    expect(issues).toEqual([{ slug: 'photo' }]);
    expect(events).toEqual([]);
    expect(renderMedia.mock.calls).toEqual([[{ props: { slug: 'photo', galleryResponsive: true } }]]);
  });

  it('rejects source ownership on a non-media element while allowing a source to use image metadata', () => {
    const events: MediaHtmlEvent[] = [];
    const output = renderMediaRawHtml({
      html: '<div data-media-slug="photo">not an image</div><picture><source data-media-slug="photo"></picture>', media, renderMedia: renderPhoto,
    }, { report: event => events.push(event) });
    expect(output).toBe('<picture><source data-media-slug="photo" src="/photo" alt="Library"></picture>');
    expect(events).toEqual([]);
  });

  it.each([
    ['picture', '<picture><source data-media-slug="ghost"></picture>', ''],
    ['video', '<video><source data-media-slug="ghost"></video>', ''],
    ['audio', '<audio><source data-media-slug="ghost"></audio>', ''],
    ['video with its own src', '<video src="/movie"><source data-media-slug="ghost"></video>', '<video src="/movie"></video>'],
    ['video with fallback content', '<video><b>Fallback</b><source data-media-slug="ghost"></video>', '<video><b>Fallback</b></video>'],
  ])('prunes rejected sources from %s without discarding usable fallbacks', (_name, html, expected) => {
    const events: MediaHtmlEvent[] = [];
    expect(renderMediaRawHtml({ html, media, renderMedia: renderPhoto }, { report: event => events.push(event) })).toBe(expected);
    expect(events).toEqual([{ code: 'unknown-media-slug', detail: '{"slug":"ghost"}' }]);
  });

  it('preserves empty media containers that had no rejected children', () => {
    expect(renderMediaRawHtml({ html: '<audio></audio><video></video><picture></picture>', media, renderMedia: renderPhoto }))
      .toBe('<audio></audio><video></video><picture></picture>');
  });
});

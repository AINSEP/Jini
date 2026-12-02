import { expect, it, vi } from 'vitest';
import { createPublicPageWidgetRenderer, finishPublicPageFormResult } from '../response-markup.js';

const marker = (config: Record<string, string>, { body = '' }: { body?: string } = {}) =>
  `<div data-embed-config='${JSON.stringify(config)}'>${body}</div>`;

it('selects only named partial markers and preserves the plugin host validator', () => {
  const validateHtml = vi.fn(({ html }: { html: string }) => html);
  const render = createPublicPageWidgetRenderer({ defaultSlots: {}, validateHtml });
  const html = marker({ type: 'partial', id: 'promo' }) + marker({ type: 'partial' })
    + marker({ type: 'partial', id: '' }) + marker({ type: 'widget', id: 'other' });
  expect(render.readNames({ html })).toEqual(['promo']);
  expect(render.validateHtml).toBe(validateHtml);
  // Admission happens in the plugin host, before expansion; discovery does not validate HTML.
  expect(validateHtml).not.toHaveBeenCalled();
});

it('expands plugin slots without consuming unrelated theme slots or mutating the fragments', () => {
  const render = createPublicPageWidgetRenderer({ defaultSlots: { nav: { source: 'nav.html' } }, validateHtml: ({ html }) => html });
  const fragments = Object.freeze({ promo: '<strong>Sale</strong>' });
  const themeMarker = marker({ type: 'partial', id: 'nav' }, { body: 'Theme navigation' });
  expect(render.expand({ html: marker({ type: 'partial', id: 'promo' }) + themeMarker,
    partials: fragments, slots: { promo: { source: 'promo.html' } } }))
    .toBe('<strong>Sale</strong>' + themeMarker);
  expect(fragments).toEqual({ promo: '<strong>Sale</strong>' });
  expect(render.expand({ html: marker({ type: 'partial', id: 'promo' }), partials: { promo: '' }, slots: { promo: { source: 'promo.html' } } })).toBe('');
});

const markup = {
  successClass: 'form-success', errorClass: 'form-error', fieldErrorClass: 'field-error',
  hooks: { form: 'data-host-form', success: 'data-host-success', error: 'data-host-error' },
};
const feedback = {
  validationMessages: () => [], validationSummary: 'Fix the fields.', tooFast: 'Wait a moment.',
  rateLimited: () => 'Try later.', error: 'Try again.',
};

it('opens only off-site links and applies the injected form success hooks', () => {
  const html = '<a href="https://other.example/news">Off-site</a><a href="https://site.example/news">Local</a>'
    + '<form data-form-slug="contact"><input name="email"></form>'
    + '<div data-host-success data-form-slug="contact" hidden>Sent</div>';
  const finished = finishPublicPageFormResult({ html, siteHost: 'site.example',
    formResult: { kind: 'success', slug: 'contact' }, markup, feedback });
  expect(finished).toContain('<a href="https://other.example/news" rel="noopener noreferrer" target="_blank">');
  expect(finished).toContain('<a href="https://site.example/news">');
  expect(finished).toContain('<form hidden data-form-slug="contact">');
  expect(finished).toContain('<div data-host-success data-form-slug="contact">Sent</div>');
});

it('leaves feedback alone without a matching result and still finalizes off-site links', () => {
  const html = '<a href="/about">Local</a><form data-form-slug="contact"></form>';
  expect(finishPublicPageFormResult({ html, siteHost: 'site.example', formResult: undefined, markup, feedback })).toBe(html);
  expect(finishPublicPageFormResult({ html, siteHost: 'site.example', formResult: { kind: 'success', slug: 'missing' }, markup, feedback })).toBe(html);
  const linked = finishPublicPageFormResult({ html: '<a href="https://other.example">Other</a>',
    siteHost: 'site.example', formResult: undefined, markup, feedback });
  expect(linked).toContain('target="_blank"');
});

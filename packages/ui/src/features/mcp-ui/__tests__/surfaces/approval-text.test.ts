import { describe, expect, it } from 'vitest';
import { renderConfirmationDocument } from '../../surfaces/confirmation.js';
import { renderDetailList } from '../../surfaces/document.js';
import { toolApprovalConfirmation } from '../../surfaces/tool-approval.js';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const body = (value: unknown) => parse(renderDetailList({ details: [{ label: 'Message', value }] }));
/** What a reader sees without opening anything: closed disclosures keep only their summary. */
function visibleText(doc: Document): string {
  doc.querySelectorAll('details:not([open]) > :not(summary), style, script').forEach((node) => node.remove());
  return doc.body.textContent ?? '';
}

describe('message text on approval cards', () => {
  it('shows a multi-line body without a click, with its line breaks', () => {
    const value = 'Hi Sam,\n\nThe invoice is overdue.\nPlease pay today.';
    const doc = body(value);
    expect(doc.querySelector('details')).toBeNull();
    const shown = doc.querySelector<HTMLElement>('.mcpui-detail-text')!;
    expect(shown.textContent).toBe(value);
    expect(shown.getAttribute('style')).toContain('white-space:pre-wrap');
  });

  it.each([
    ['x'.repeat(401), '1 more character'],
    ['x'.repeat(450), '50 more characters'],
    [`${'line\n'.repeat(8)}hidden`, '7 more characters'],
    [`${'x'.repeat(399)}\u{1F600}\u{1F600}`, '2 more characters'],
  ])('says how much is cut beside Show more (%#)', (value, marker) => {
    const summary = body(value).querySelector('summary')!;
    expect(summary.querySelector('.mcpui-detail-cut')?.textContent).toBe(marker);
    expect(summary.textContent).toContain('Show more');
    expect(summary.parentElement?.querySelector('.mcpui-detail-full')?.textContent).toBe(value);
  });

  it.each([
    '[URGENT] call me\nnow',
    '<sam@example.com> wrote:\nhello',
    'Set the flag like { mode: on }\nthen restart {now: true}',
    '{ not json\nat all',
  ])('does not take ordinary prose for code: %s', (value) => {
    expect(visibleText(body(value))).toContain(value);
  });

  it.each([
    ['<!doctype html>\n<p>Hi</p>', 'HTML · 2 lines · 25 characters'],
    ['{\n"a": 1\n}', 'JSON · 3 lines · 10 characters'],
    ['.a {\n  color: red;\n}', 'CSS · 3 lines · 20 characters'],
  ])('keeps real code closed and states its kind and length', (value, summary) => {
    const disclosure = body(value).querySelector('details.mcpui-detail-code')!;
    expect(disclosure.hasAttribute('open')).toBe(false);
    expect(disclosure.querySelector('summary')?.textContent).toBe(summary);
  });

  it('escapes the open text', () => {
    const value = 'Hello\n<img src=x onerror=alert(1)>';
    const html = renderDetailList({ details: [{ label: 'Message', value }] });
    expect(html).not.toContain('<img');
    expect(parse(html).querySelector('.mcpui-detail-text')?.textContent).toBe(value);
  });

  it('shows the message of a generic approval above the closed technical details', () => {
    const value = 'Hi Sam,\nplease pay today.';
    const spec = toolApprovalConfirmation({ descriptor: { id: 'email.send' }, input: { to: 'sam@example.com', message: { bodyText: value } }, locale: 'en' });
    expect(spec.details).toEqual([{ label: 'Body text', value }]);
    const html = renderConfirmationDocument({ title: spec.title, details: spec.details, detailDisclosure: spec.detailDisclosure!, confirm: { label: 'Send', toolName: 't', params: {} } });
    expect(visibleText(parse(html))).toContain(value);
  });
});

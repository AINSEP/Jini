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

  it('keeps all of a long caption readable on the confirmation card, but not long code', () => {
    const caption = `${'A line about the harvest.\n'.repeat(40)}The last line.`;
    const sql = `SELECT *\n${'-- filler\n'.repeat(60)}FROM orders`;
    const doc = parse(renderConfirmationDocument({
      title: 'Publish?', confirm: { label: 'Publish', toolName: 'publish', params: {} },
      details: [{ label: 'caption', value: caption }, { label: 'sql', value: sql, format: 'code' }],
    }));
    expect(doc.querySelector('.mcpui-detail-cut')).toBeNull();
    expect(visibleText(doc)).toContain(caption);
    expect(visibleText(doc)).not.toContain('-- filler');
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
    expect(spec.details).toEqual([{ label: 'To', value: 'sam@example.com' }, { label: 'Message › Body text', value }]);
    const html = renderConfirmationDocument({ title: spec.title, details: spec.details, detailDisclosure: spec.detailDisclosure!, confirm: { label: 'Send', toolName: 't', params: {} } });
    expect(visibleText(parse(html))).toContain(value);
  });

  const approve = (input: unknown, details: { label: string; value: unknown }[] = []) =>
    toolApprovalConfirmation({ descriptor: { id: 'email.send' }, input, locale: 'en', details });

  it('shows every argument openly, hides secrets and counts the rows past twelve', () => {
    const spec = approve({ to: ['sam@example.com', 'kim@example.com'], smtpPassword: 'hunter2', urgent: true, retries: 3 });
    expect(spec.details).toEqual([
      { label: 'To', value: 'sam@example.com, kim@example.com' },
      { label: 'Smtp password', value: 'Hidden value, 7 characters' },
      { label: 'Urgent', value: true },
      { label: 'Retries', value: 3 },
    ]);
    expect(JSON.stringify(spec)).not.toContain('hunter2');
    const many = approve(Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`field${index}`, index])));
    expect(many.details).toHaveLength(12);
    expect(many.detailDisclosure?.label).toBe('Details (3 more fields)');
  });

  it('adds what the host left out after its own rows', () => {
    const body = 'Hello,\nplease pay today.';
    const host = [{ label: 'Recipient', value: 'recipient@example.test' }];
    expect(approve({ to: 'recipient@example.test', subject: 'Invoice', cc: 'copy@example.test', body }, host).details).toEqual([
      ...host, { label: 'Subject', value: 'Invoice' }, { label: 'Cc', value: 'copy@example.test' }, { label: 'Body', value: body },
    ]);
  });

  it('shows the words of an HTML message above its closed source', () => {
    const html = '<p>Hi Sam &amp; Kim,</p><p>please <b>pay</b> today.</p>';
    const spec = approve({ html });
    expect(spec.details).toEqual([
      { label: 'HTML', value: 'Hi Sam & Kim,\nplease pay today.' },
      { label: 'HTML', value: html },
    ]);
  });

  it('opens the readable words of an HTML email body while keeping the source available', () => {
    const html = '<p>Hi Sam &amp; Kim.</p>';
    const to = { label: 'Recipient', value: 'sam@example.com' };
    const bodyRows = [{ label: 'Body', value: 'Hi Sam & Kim.' }, { label: 'Body', value: html }];
    expect(approve({ to: to.value, body: html }, [to]).details).toEqual([to, ...bodyRows]);
    expect(approve({ to: to.value, body: html }, [to, { label: 'Mensaje', value: html }]).details).toEqual([
      to, ...bodyRows.map(row => ({ ...row, label: 'Mensaje' })),
    ]);
  });

  it('reads a crafted run of colons once and keeps prose after a # or @ open', () => {
    const colons = `.a {${':'.repeat(100_000)}}`;
    expect(body(colons).querySelector('.mcpui-detail-code')).toBeNull();
    for (const value of ['# Please send {amount: 100} to me {a: b}', '@sam pay me today, it is urgent. {a: b}']) {
      expect(visibleText(body(value))).toContain(value);
    }
    expect(body('@media screen {\n  .a:hover { color: red; }\n}').querySelector('.mcpui-detail-code')).not.toBeNull();
  });
});

it('keeps routing complete past both limits and wraps literal body text in a scrollable preview', () => {
  const bcc = Array.from({ length: 30 }, (_, index) => `recipient${index}@example.org`);
  const subject = '<b>Meeting</b>' + 's'.repeat(450);
  const message = '<p>Hello</p>\n'.repeat(40);
  const input = { ...Object.fromEntries(bcc.map((_, index) => [`key${index}`, index])), bcc, subject, message };
  for (const details of [[], [{ label: 'Action', value: 'Send' }]]) {
    const spec = toolApprovalConfirmation({ descriptor: { id: 'send' }, input, locale: 'en', details });
    const doc = parse(renderConfirmationDocument({ title: spec.title, details: spec.details, detailDisclosure: spec.detailDisclosure!,
      confirm: { label: 'Send', toolName: 't', params: {} } }));
    const preview = doc.querySelector<HTMLElement>('.mcpui-detail-preview')!;
    expect(preview.textContent).toBe(message);
    expect(preview.style.overflowY).toBe('auto');
    expect(preview.style.maxHeight).toBeTruthy();
    expect(preview.querySelector('p')).toBeNull();
    expect(preview.closest('details')?.querySelector('.mcpui-detail-full')?.textContent).toBe(message);
    const open = visibleText(doc);
    expect(open).toContain(bcc.join(', '));
    expect(open).toContain(subject);
    expect(open).toContain(message);
  }
});

it('renders the full send body at the draft limit with its final line intact', () => {
  const finalLine = '\nLast <line> &.';
  const body = finalLine.padStart(48_000, 'x');
  expect(body).toHaveLength(48_000);
  const spec = toolApprovalConfirmation({ descriptor: { id: 'mail.send_draft' },
    input: { body, to: 'recipient@example.test' }, locale: 'en' });
  const doc = parse(renderConfirmationDocument({ title: spec.title, details: spec.details, detailDisclosure: spec.detailDisclosure!,
    confirm: { label: 'Send', toolName: 't', params: {} } }));
  const preview = doc.querySelector<HTMLElement>('.mcpui-detail-preview');
  expect(preview?.textContent).toBe(body);
  expect(preview?.style.overflowY).toBe('auto');
  expect(preview?.querySelector('line')).toBeNull();
});

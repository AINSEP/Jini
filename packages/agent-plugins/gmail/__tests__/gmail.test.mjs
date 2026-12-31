import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMailboxTools } from '../tools.mjs';

const account = 'from@example.test';
const recipient = 'to@example.test';
const review = { from: account, to: recipient, cc: '', bcc: '', subject: 'Status' };
const version = { draftId: 'd1', messageId: 'm1' };
const draft = { id: 'd1', message: { id: 'm1', threadId: 't1' } };
const headers = values => Object.entries(values).map(([name, value]) => ({ name, value }));
const reviewed = { ...draft, message: { ...draft.message, payload: {
  mimeType: 'text/plain', body: { size: 0 }, headers: headers(review),
} } };

function harness(responses, { accessToken = 'access-fixture', approve = false, files, limits } = {}) {
  const seen = [];
  const approvals = [];
  const tools = createMailboxTools({
    accessToken,
    files,
    ...limits,
    authorizeWrite(name) {
      approvals.push(name);
      return approve;
    },
  });
  const fetchImpl = async (url, init) => {
    seen.push({ url, ...init });
    assert.equal(init.headers.Authorization, 'Bearer access-fixture');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    const value = responses.shift();
    assert.notEqual(value, undefined, 'unexpected request to ' + url.pathname);
    if (value instanceof Error) throw value;
    return value instanceof Response ? value : Response.json(value);
  };

  return {
    seen, approvals, tools,
    call(name, args) {
      const tool = tools.find(tool => tool.name === name);
      return tool.handler({ args, ctx: { fetchImpl } });
    },
  };
}

test('lists unread inbox metadata and preserves the page token and decoded headers', async () => {
  const service = harness([
    { messages: [{ id: 'm1' }], nextPageToken: 'after' },
    { id: 'm1', threadId: 't1', labelIds: ['UNREAD'], snippet: 'Preview',
      payload: { headers: headers({ Subject: '=?utf-8?Q?Status_=E2=9C=93?=', From: account, Date: 'today' }) } },
  ]);
  const result = await service.call('mail.list_unread', { pageToken: 'before', limit: 2 });
  assert.deepEqual(result, { content: [], structuredContent: {
    messages: [{ messageId: 'm1', threadId: 't1', subject: 'Status ✓', from: account,
      date: 'today', unread: true, snippet: 'Preview' }], nextPageToken: 'after',
  } });
  assert.deepEqual([...service.seen[0].url.searchParams], [
    ['maxResults', '2'], ['pageToken', 'before'], ['labelIds', 'INBOX'], ['labelIds', 'UNREAD'],
  ]);
  assert.deepEqual(service.seen[1].url.searchParams.getAll('metadataHeaders'), ['Subject', 'From', 'Date']);
  assert.deepEqual(service.approvals, []);
});

test('passes search filters through without forcing inbox labels', async () => {
  const service = harness([{}]);
  const result = await service.call('mail.search', { query: 'from:to@example.test' });
  assert.deepEqual(result.structuredContent, { messages: [], nextPageToken: null });
  assert.deepEqual([...service.seen[0].url.searchParams], [['q', 'from:to@example.test'], ['maxResults', '8']]);
});

test('pages a chronological thread and selects inline plain content over attachments', async () => {
  const attachment = { mimeType: 'text/plain', filename: 'private.txt', body: { data: 'c2VjcmV0' } };
  const plain = { mimeType: 'text/plain', headers: headers({ 'Content-Type': 'text/plain; charset="iso-8859-1"' }),
    body: { data: Buffer.from('café', 'latin1').toString('base64url') } };
  const message = { id: 'm1', internalDate: '1', threadId: 't1', payload: {
    mimeType: 'multipart/mixed', parts: [attachment, plain],
    headers: headers({ Subject: 'Status', From: account, To: recipient, 'Reply-To': 'reply@example.test' }),
  } };
  const newest = { id: 'm2', internalDate: '10', threadId: 't1', snippet: 'x'.repeat(1801),
    payload: { mimeType: 'text/html' } };
  const thread = { id: 't1', messages: [newest, message] };
  const service = harness([thread, thread, thread]);
  const result = await service.call('mail.read_thread', { threadId: 't1', limit: 1 });
  assert.deepEqual(result.structuredContent, { threadId: 't1', totalMessages: 2, nextBeforeMessageId: 'm2',
    messages: [{ messageId: 'm2', threadId: 't1', subject: '', from: '', date: '', unread: false, to: '',
      cc: '', replyTo: '', body: 'x'.repeat(1800), bodySource: 'snippet', bodyTruncated: true }],
  });
  const before = await service.call('mail.read_thread', { threadId: 't1', beforeMessageId: 'm2' });
  assert.deepEqual(before.structuredContent, { threadId: 't1', totalMessages: 2, nextBeforeMessageId: null,
    messages: [{ messageId: 'm1', threadId: 't1', subject: 'Status', from: account, date: '', unread: false,
      to: recipient, cc: '', replyTo: 'reply@example.test', body: 'café', bodySource: 'plain', bodyTruncated: false }],
  });
  const stale = await service.call('mail.read_thread', { threadId: 't1', beforeMessageId: 'gone' });
  assert.deepEqual(stale, { isError: true, content: [{ type: 'text',
    text: 'The message cursor is no longer in this thread. Read the latest page again.' }] });
});

test('creates a plain-text draft and returns the exact review for approval', async () => {
  const service = harness([{ emailAddress: account }, draft, reviewed], { approve: true });
  const result = await service.call('mail.create_draft', { to: [recipient], subject: 'Status', body: 'Line one\nLine two' });
  assert.deepEqual(result.structuredContent, { ...version, threadId: 't1', body: 'Line one\nLine two',
    bodyTruncated: false, sendReview: { ...review, attachments: '', body: '', htmlVersion: '' } });
  assert.deepEqual(service.approvals, ['mail.create_draft']);
  assert.equal(service.seen[1].method, 'POST');
  const { raw, threadId } = JSON.parse(service.seen[1].body).message;
  assert.equal(threadId, undefined);
  assert.equal(Buffer.from(raw, 'base64url').toString(), [
    'From: ' + account, 'To: ' + recipient, 'Subject: Status', 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    '', Buffer.from('Line one\r\nLine two').toString('base64'), '',
  ].join('\r\n'));
});

test('creates threaded replies with the parent subject and canonical references', async () => {
  const parent = { threadId: 't1', payload: { headers: headers(
    { 'Message-ID': '<parent@example.test>', References: '<root@example.test> <parent@example.test>', Subject: 'Status' }) } };
  const service = harness([parent, { emailAddress: account }, draft, new Response(null, { status: 404 })], { approve: true });
  const result = await service.call('mail.create_draft', { to: [recipient], body: 'reply', replyToMessageId: 'parent' });
  assert.deepEqual(result.structuredContent, { ...version, threadId: 't1', body: 'reply', bodyTruncated: false, sendReview: null,
    sendReviewUnavailable: 'The saved draft could not be read for send approval. Open it in the mailbox to review it.' });
  const { raw, threadId } = JSON.parse(service.seen[2].body).message;
  assert.equal(threadId, 't1');
  assert.match(Buffer.from(raw, 'base64url').toString(), /Subject: Status\r\nIn-Reply-To: <parent@example.test>\r\nReferences: <root@example.test>\r\n <parent@example.test>\r\n/);
});

test('replaces the current plain draft while keeping the subject and sender', async () => {
  const current = { ...draft, message: { ...draft.message,
    payload: { mimeType: 'text/plain', headers: headers({ From: account, Subject: 'Status' }) } } };
  const service = harness([current, draft, reviewed], { approve: true });
  const result = await service.call('mail.update_draft', { ...version, to: [recipient], body: 'edited' });
  assert.deepEqual(result.structuredContent, { ...version, threadId: 't1', body: 'edited', bodyTruncated: false, sendReview: { ...review, attachments: '', body: '', htmlVersion: '' } });
  assert.equal(service.seen[1].url.pathname, '/gmail/v1/users/me/drafts/d1');
  assert.equal(service.seen[1].method, 'PUT');
  const { raw } = JSON.parse(service.seen[1].body).message;
  assert.match(Buffer.from(raw, 'base64url').toString(), /^From: from@example.test\r\nTo: to@example.test\r\nSubject: Status\r\n/);
});

test('refuses stale versions and refuses to replace richly formatted content', async () => {
  const service = harness([draft, { ...draft, message: { ...draft.message, payload: { mimeType: 'multipart/mixed' } } }],
    { approve: true });
  const stale = await service.call('mail.update_draft', { ...version, messageId: 'old', to: [recipient], body: 'edit' });
  assert.match(stale.content[0].text, /^This draft changed\./);
  const rich = await service.call('mail.update_draft', { ...version, to: [recipient], body: 'edit' });
  assert.match(rich.content[0].text, /preserve attachments or rich formatting\.$/);
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET']);
});

test('submits the exact reviewed MIME when the draft has not changed', async () => {
  const raw = 'fixture-mime';
  const service = harness([reviewed, { ...draft, message: { ...draft.message, raw } },
    { id: 'sent1', threadId: 't1' }], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, body: '' });
  assert.deepEqual(result.structuredContent, { sent: true, messageId: 'sent1', threadId: 't1' });
  assert.deepEqual(service.seen.slice(0, 2).map(({ url }) => url.searchParams.get('format')), ['full', 'raw']);
  assert.equal(service.seen[2].url.pathname, '/gmail/v1/users/me/drafts/send');
  assert.deepEqual(JSON.parse(service.seen[2].body), { id: 'd1', message: { raw, threadId: 't1' } });
});

test('refuses a send when the draft changes between review and raw retrieval', async () => {
  const body = 'Before';
  const changed = { ...draft, message: { ...draft.message, id: 'm2', raw: 'changed-mime' } };
  const service = harness([draftWithBody(body), changed], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, body });
  assert.equal(result.content[0].text, 'This draft changed. Review the current version before editing or sending.');
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET']);
});

test('refuses changed review recipients before loading raw contents', async () => {
  const service = harness([reviewed], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, bcc: 'unexpected@example.test' });
  assert.deepEqual(result, { isError: true, content: [{ type: 'text',
    text: 'The sender, recipients, or subject differ from the approved review. Review the draft again.' }] });
  assert.equal(service.seen.length, 1);
});

test('does not retry or expose an uncertain send error', async () => {
  const service = harness([reviewed, { ...draft, message: { ...draft.message, raw: 'fixture-mime' } },
    new Error('sensitive request details')], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, body: '' });
  assert.deepEqual(result, { isError: true, content: [{ type: 'text', text: 'Check Sent and Drafts before retrying.' }] });
  assert.equal(service.seen.length, 3);
});

test('requires a host credential and denies every unapproved write before contacting the mailbox', async () => {
  const service = harness([], { accessToken: '' });
  assert.deepEqual(service.tools.map(tool => [tool.name, tool.annotations.readOnlyHint]), [
    ['mail.search', true], ['mail.list_unread', true], ['mail.read_thread', true],
    ['mail.create_draft', false], ['mail.update_draft', false], ['mail.send_draft', false],
    ['mail.list_drafts', true], ['mail.read_draft', true], ['mail.delete_draft', false],
  ]);
  assert.equal(service.tools.some(tool => 'accessToken' in tool.inputSchema.properties), false);
  const read = await service.call('mail.list_unread', {});
  assert.equal(read.content[0].text, 'Connect the mailbox before using this tool.');
  for (const name of ['mail.create_draft', 'mail.update_draft', 'mail.send_draft']) {
    const result = await service.call(name, { approved: true });
    assert.deepEqual(result, { isError: true, content: [{ type: 'text', text: 'This mailbox change requires approval.' }] });
  }
  assert.deepEqual(service.approvals, ['mail.create_draft', 'mail.update_draft', 'mail.send_draft']);
  assert.deepEqual(service.seen, []);
});

const attached = { ...reviewed, message: { ...reviewed.message, payload: { mimeType: 'multipart/mixed',
  headers: headers(review), parts: [
    { mimeType: 'text/plain', filename: '', body: { size: 0 } },
    { mimeType: 'application/pdf', filename: 'report.pdf', body: { attachmentId: 'a1', size: 2048 } },
  ] } } };
const listing = '"report.pdf" (application/pdf, 2048 bytes)';

test('the send review lists attachments and a different list is refused before sending', async () => {
  const service = harness([attached, attached, { ...draft, message: { ...draft.message, raw: 'fixture-mime' } },
    { id: 'sent1', threadId: 't1' }], { approve: true });
  const refused = await service.call('mail.send_draft', { ...version, ...review, body: '' });
  assert.equal(refused.content[0].text,
    `The attachments differ from the approved review. The draft now has: ${listing}. Review the draft again.`);
  assert.equal(service.seen.length, 1);
  const sent = await service.call('mail.send_draft', { ...version, ...review, body: '', attachments: listing });
  assert.equal(sent.structuredContent.sent, true);
});

test('refuses to send an attachment-only draft even when the attachment list matches', async () => {
  const payload = { ...attached.message.payload, parts: attached.message.payload.parts.slice(1) };
  const attachmentOnly = { ...attached, message: { ...attached.message, payload } };
  const service = harness([attachmentOnly, attachmentOnly], { approve: true });
  const saved = await service.call('mail.read_draft', { draftId: version.draftId });
  assert.equal(saved.structuredContent.sendReview, null);
  const result = await service.call('mail.send_draft', { ...version, ...review, body: '', attachments: listing });
  assert.equal(result.content[0].text, 'Exactly one complete, readable plain-text body could not be verified. Review and send this draft in the mailbox.');
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET']);
});

test('refuses text that the mailbox holds separately even with an empty inline value', async () => {
  const payload = { ...reviewed.message.payload, body: { size: 4, data: '', attachmentId: 'text1' } };
  const unfetched = { ...reviewed, message: { ...reviewed.message, payload } };
  const service = harness([unfetched], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, body: '' });
  assert.equal(result.content[0].text, 'Exactly one complete, readable plain-text body could not be verified. Review and send this draft in the mailbox.');
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET']);
});

test('too many attachments to show leaves no send review', async () => {
  const parts = Array.from({ length: 20 }, (_, index) =>
    ({ mimeType: 'application/pdf', filename: `attachment-${index}.pdf`, body: { size: 1 } }));
  const crowded = { ...attached, message: { ...attached.message, payload: { ...attached.message.payload, parts } } };
  const service = harness([{ emailAddress: account }, draft, crowded], { approve: true });
  const result = await service.call('mail.create_draft', { to: [recipient], subject: 'Status', body: 'body' });
  assert.equal(result.structuredContent.sendReview, null);
});

test('the send review compares the whole text within the display limit and the HTML version', async () => {
  const data = value => ({ data: Buffer.from(value).toString('base64url') });
  const body = 'é'.repeat(8000);
  const mixed = { ...reviewed, message: { ...reviewed.message, payload: { mimeType: 'multipart/alternative',
    headers: headers(review), parts: [
      { mimeType: 'text/plain', body: data(body) },
      { mimeType: 'text/html', body: data('<p>Something <b>else</b></p>') },
    ] } } };
  const htmlVersion = 'An HTML version is included. Its text differs from the plain text, so check the draft in the mailbox before sending.';
  const service = harness([mixed, mixed, mixed, { ...draft, message: { ...draft.message, raw: 'fixture-mime' } },
    { id: 'sent1', threadId: 't1' }], { approve: true });
  const wrongText = await service.call('mail.send_draft', { ...version, ...review, htmlVersion });
  assert.equal(wrongText.content[0].text,
    `The message text differs from the approved review. The draft now reads: ${JSON.stringify(body)}. Review the draft again.`);
  const noNote = await service.call('mail.send_draft', { ...version, ...review, body });
  assert.match(noNote.content[0].text, /^The HTML note differs/);
  const sent = await service.call('mail.send_draft', { ...version, ...review, body, htmlVersion });
  assert.equal(sent.structuredContent.sent, true);
});

function draftWithBody(text) {
  return { ...reviewed, message: { ...reviewed.message, payload: {
    ...reviewed.message.payload, body: { data: Buffer.from(text).toString('base64url') },
  } } };
}

test('sends the reviewed MIME for a body at the draft limit', async () => {
  const body = 'x'.repeat(47_993) + '\nFinish';
  const current = draftWithBody(body);
  const raw = 'fixture-mime';
  const service = harness([current, current, { ...draft, message: { ...draft.message, raw } },
    { id: 'sent1', threadId: 't1' }], { approve: true });
  const saved = await service.call('mail.read_draft', { draftId: version.draftId });
  assert.equal(body.length, 48_000);
  assert.equal(saved.structuredContent.sendReview.body, body);
  const sendTool = service.tools.find(tool => tool.name === 'mail.send_draft');
  assert.equal(sendTool.inputSchema.properties.body.maxLength, body.length);
  const sent = await service.call('mail.send_draft', { ...version, ...saved.structuredContent.sendReview });
  assert.equal(sent.structuredContent.sent, true);
  assert.deepEqual(JSON.parse(service.seen[3].body), { id: 'd1', message: { raw, threadId: 't1' } });
});

test('refuses a send when the message changed after the first 8,000 characters', async () => {
  const prefix = 'x'.repeat(8000);
  const changed = draftWithBody(prefix + 'after!');
  const service = harness([draftWithBody(prefix + 'before'), changed, changed], { approve: true });
  const saved = await service.call('mail.read_draft', { draftId: version.draftId });
  assert.equal(saved.structuredContent.sendReview.body, prefix + 'before');
  // A previously displayed excerpt cannot approve a revision with a different suffix.
  const truncated = await service.call('mail.send_draft', { ...version, ...review, body: prefix + '\n[cut, 6 more characters]' });
  assert.match(truncated.content[0].text, /^The message text differs from the approved review/);
  const result = await service.call('mail.send_draft', { ...version, ...saved.structuredContent.sendReview });
  assert.equal(result.content[0].text,
    `The message text differs from the approved review. The draft now reads: ${JSON.stringify(prefix + 'after!')}. Review the draft again.`);
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET', 'GET']);
});

test('refuses drafts longer than the full approval display can carry', async () => {
  const body = 'x'.repeat(48_000);
  const oversized = draftWithBody(body + '!');
  const service = harness([oversized, oversized], { approve: true });
  const saved = await service.call('mail.read_draft', { draftId: version.draftId });
  assert.equal(saved.structuredContent.sendReview, null);
  const result = await service.call('mail.send_draft', { ...version, ...review, body });
  assert.equal(result.content[0].text, 'The message text is too long to show in full for approval. Review and send it in the mailbox.');
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET']);
});

test('every part that is not the shown text is named in the attachments', async () => {
  const data = value => ({ data: Buffer.from(value).toString('base64url'), size: value.length });
  const mixed = { ...reviewed, message: { ...reviewed.message, payload: { mimeType: 'multipart/mixed', headers: headers(review), parts: [
    { mimeType: 'text/plain', body: data('Hello') },
    { mimeType: 'image/png', body: { attachmentId: 'a1', size: 7 } },
    { mimeType: 'message/rfc822', body: { size: 9 }, parts: [{ mimeType: 'text/plain', body: data('Forwarded') }] },
  ] } } };
  const service = harness([mixed], { approve: true });
  const result = await service.call('mail.send_draft', { ...version, ...review, body: 'Hello' });
  assert.equal(result.content[0].text, 'The attachments differ from the approved review. The draft now has: '
    + '"image/png" (image/png, 7 bytes); "message/rfc822" (message/rfc822, 9 bytes). Review the draft again.');
});

test('lists drafts and reads one with its send review', async () => {
  const listed = harness([{ drafts: [{ id: 'd1' }] }, reviewed]);
  const list = await listed.call('mail.list_drafts', {});
  assert.deepEqual(list.structuredContent.drafts.map(row => [row.draftId, row.messageId, row.to, row.subject]),
    [['d1', 'm1', recipient, 'Status']]);
  const read = await harness([reviewed]).call('mail.read_draft', { draftId: 'd1' });
  assert.equal(read.structuredContent.sendReview.subject, 'Status');
});

test('a draft is deleted only when the recipients and subject match', async () => {
  const service = harness([reviewed, reviewed, new Response(null, { status: 204 })], { approve: true });
  const refused = await service.call('mail.delete_draft', { ...version, to: recipient, subject: 'Other' });
  assert.match(refused.content[0].text, /was not deleted/);
  const deleted = await service.call('mail.delete_draft', { ...version, to: recipient, subject: 'Status' });
  assert.equal(deleted.structuredContent.deleted, true);
  assert.equal(service.seen.at(-1).method, 'DELETE');
});

test('a host file is attached around the saved draft', async () => {
  const raw = Buffer.from('To: to@example.test\r\nContent-Type: text/plain\r\n\r\nHello').toString('base64url');
  const saved = { ...draft, message: { ...draft.message, raw } };
  const files = { read: async () => ({ name: 'a.pdf', mimeType: 'application/pdf', bytes: Buffer.from('pdf') }) };
  const service = harness([saved, draft, reviewed], { approve: true, files });
  const result = await service.call('mail.attach_file', { ...version, fileId: 'f1', fileName: 'a.pdf' });
  assert.equal(result.structuredContent.messageId, 'm1');
  const wire = Buffer.from(JSON.parse(service.seen[1].body).message.raw, 'base64url').toString();
  assert.match(wire, /multipart\/mixed[\s\S]*Content-Type: text\/plain\r\n\r\nHello[\s\S]*filename\*=UTF-8''a\.pdf/);
});

test('an oversized or unconfigured file is not attached', async () => {
  assert.equal(harness([]).tools.some(tool => tool.name === 'mail.attach_file'), false);
  const files = { read: async () => ({ name: 'a.bin', bytes: Buffer.alloc(3 * 1024 * 1024 + 1) }) };
  const service = harness([{ ...draft, message: { ...draft.message, raw: 'eA' } }], { approve: true, files });
  const result = await service.call('mail.attach_file', { ...version, fileId: 'f1', fileName: 'a.bin' });
  assert.match(result.content[0].text, /attachment limit is 3145728 bytes/);
  assert.equal(service.seen.length, 1);
});

test('creates a draft with a host file and rewrites its body without changing that file', async () => {
  const files = { read: async (id, { maxBytes }) => {
    assert.equal(id, 'f1');
    assert.equal(maxBytes, 3 * 1024 * 1024);
    return { name: 'report.bin', mimeType: 'application/octet-stream', bytes: Buffer.from([0, 255, 1]) };
  } };
  const refs = [{ fileId: 'f1', fileName: 'report.bin' }];
  const fixturePayload = body => ({ mimeType: 'multipart/mixed', headers: headers(review),
    parts: [
      { mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') } },
      { mimeType: 'application/octet-stream', filename: 'report.bin', body: { size: 3 } },
    ],
  });
  const initial = { ...draft, message: { ...draft.message, payload: fixturePayload('before') } };
  const created = harness([{ emailAddress: account }, draft, initial], { approve: true, files });
  const create = await created.call('mail.create_draft', { to: [recipient], subject: 'Status', body: 'before', files: refs });
  assert.equal(create.structuredContent.sendReview.attachments, '"report.bin" (application/octet-stream, 3 bytes)');
  const { raw } = JSON.parse(created.seen[1].body).message;
  const before = Buffer.from(raw, 'base64url').toString('latin1');
  assert.match(before, /filename\*=UTF-8''report\.bin\r\nContent-Transfer-Encoding: base64\r\n\r\nAP8B/);

  const changed = { ...draft, message: { ...draft.message, id: 'm2', payload: fixturePayload('after') } };
  const updated = harness([initial, { ...draft, message: { ...draft.message, raw } }, changed, changed], { approve: true });
  const update = await updated.call('mail.update_draft', { ...version, to: [recipient], body: 'after' });
  assert.equal(update.structuredContent.messageId, 'm2');
  assert.equal(update.structuredContent.sendReview.body, 'after');
  const after = Buffer.from(JSON.parse(updated.seen[2].body).message.raw, 'base64url').toString('latin1');
  assert.equal(after, before.replace('\r\n\r\nYmVmb3Jl\r\n', '\r\n\r\nYWZ0ZXI=\r\n'));
});

const crlf = (...rows) => rows.join('\r\n');
const plainPartWire = crlf('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: quoted-printable', '', 'Hello =E2=9C=93');
const htmlPart = html => crlf('Content-Type: text/html; charset=UTF-8', '', html);
const multipart = (type, boundary, ...parts) => crlf(`Content-Type: ${type}; boundary="${boundary}"`, '',
  ...parts.flatMap(part => ['--' + boundary, part]), '--' + boundary + '--', '');
const imagePart = crlf('Content-Type: image/png; name="logo.png"', 'Content-Disposition: inline; filename="logo.png"',
  'Content-ID: <logo@example.test>', 'Content-Transfer-Encoding: base64', '', 'iVBORw0KGgo=');
const pdfPart = crlf('Content-Type: application/pdf', 'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: base64', '', 'cGRm');
const savedMail = entity => crlf('From: ' + account, 'To: ' + recipient, 'Subject: Status',
  'Reply-To: desk@example.test', 'MIME-Version: 1.0', entity);

// Drive one update against a saved rich draft and return what would be written.
async function updateSaved(wire, args) {
  const payload = { mimeType: 'multipart/mixed', headers: headers(review), parts: [{ mimeType: 'text/plain' }] };
  const current = { ...draft, message: { ...draft.message, payload } };
  const saved = { ...draft, message: { ...draft.message, raw: Buffer.from(wire).toString('base64url') } };
  const service = harness([current, saved, draft, attached], { approve: true });
  const result = await service.call('mail.update_draft', { ...version, to: ['next@example.test'], ...args });
  const put = service.seen.find(({ method }) => method === 'PUT');
  return { result, wire: put && Buffer.from(JSON.parse(put.body).message.raw, 'base64url').toString() };
}

const bodyOf = wire => wire.slice(wire.indexOf('\r\n\r\n'));
const formatted = savedMail(multipart('multipart/mixed', 'outer',
  multipart('multipart/related', 'rel',
    multipart('multipart/alternative', 'alt', plainPartWire, htmlPart('<div><b>Hello ✓</b><img src="cid:logo@example.test"></div>')),
    imagePart),
  pdfPart));

test('changing recipients keeps formatted text, inline images and attachments byte for byte', async () => {
  const { result, wire } = await updateSaved(formatted, { body: 'Hello ✓' });
  assert.equal(result.isError, undefined);
  assert.match(wire, /^From: from@example\.test\r\nTo: next@example\.test\r\nSubject: Status\r\nMIME-Version: 1\.0\r\nReply-To: desk@example\.test\r\n/);
  assert.equal(bodyOf(wire), bodyOf(formatted));
  assert.match(result.structuredContent.sendReview.attachments, /report\.pdf/);
});

test('new text is refused for formatted HTML and nothing is written', async () => {
  const { result, wire } = await updateSaved(formatted, { body: 'Changed' });
  assert.match(result.content[0].text, /formatted HTML version .* Pass the current text unchanged/);
  assert.equal(wire, undefined);
});

test('new text replaces a bare HTML wrapper and keeps inline images and attachments', async () => {
  const bare = savedMail(multipart('multipart/mixed', 'outer',
    multipart('multipart/alternative', 'alt', plainPartWire, htmlPart('<div dir="ltr">Hello ✓<br></div>')),
    imagePart, pdfPart));
  const { result, wire } = await updateSaved(bare, { body: 'Changed' });
  assert.equal(result.isError, undefined);
  assert.equal(wire.includes('text/html'), false);
  assert.ok(wire.includes(Buffer.from('Changed').toString('base64')));
  assert.ok(wire.endsWith(['', '--outer', imagePart, '--outer', pdfPart, '--outer--', ''].join('\r\n')));
});

test('an HTML-only draft without formatting takes new text as its whole body', async () => {
  const { result, wire } = await updateSaved(savedMail(htmlPart('<div>Old</div>')), { body: 'New' });
  assert.equal(result.isError, undefined);
  assert.match(wire, /Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\nTmV3\r\n$/);
});

test('text split across parts or signed is refused unless it is unchanged', async () => {
  const split = savedMail(multipart('multipart/mixed', 'outer', plainPartWire, imagePart, plainPartWire));
  const refused = await updateSaved(split, { body: 'Changed' });
  assert.match(refused.result.content[0].text, /split across several parts/);
  const signed = savedMail(multipart('multipart/signed', 'sig', plainPartWire,
    crlf('Content-Type: application/pgp-signature', '', 'sig')));
  const blocked = await updateSaved(signed, { body: 'Changed' });
  assert.match(blocked.result.content[0].text, /multipart\/signed body cannot be rewritten/);
  const kept = await updateSaved(split, { body: 'Hello ✓\nHello ✓' });
  assert.equal(bodyOf(kept.wire), bodyOf(split));
});

test('a draft whose saved MIME has no closing delimiter is not written', async () => {
  const broken = savedMail(crlf('Content-Type: multipart/mixed; boundary="x"', '', '--x', plainPartWire));
  const { result, wire } = await updateSaved(broken, { body: 'Changed' });
  assert.equal(result.content[0].text, 'The mailbox did not return the draft attachments.');
  assert.equal(wire, undefined);
});

test('requires the complete body argument even when the reviewed body is empty', async () => {
  const service = harness([reviewed], { approve: true });
  const tool = service.tools.find(tool => tool.name === 'mail.send_draft');
  assert.ok(tool.inputSchema.required.includes('body'));
  const result = await service.call('mail.send_draft', { ...version, ...review });
  assert.match(result.content[0].text, /^The message text differs from the approved review/);
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET']);
});

test('explains an unverifiable plain-text body on read and refuses to send it', async t => {
  const part = (mimeType, data) => ({ mimeType, body: { data: Buffer.from(data).toString('base64url') } });
  const plain = part('text/plain', 'Hello');
  const html = part('text/html', '<p>Hello</p>');
  const reason = 'Exactly one complete, readable plain-text body could not be verified. Review and send this draft in the mailbox.';
  for (const [name, parts] of Object.entries({
    'HTML only': [html],
    'two plain-text parts': [plain, plain],
    'plain-text file only': [{ ...plain, headers: headers({ 'Content-Disposition': 'attachment' }) }],
    'malformed encoded text': [{ ...plain, body: { data: '???' } }],
    'incomplete text bytes': [{ ...plain, body: { ...plain.body, size: 12 } }],
    'invalid UTF-8': [{ ...plain, body: { data: '_w' } }],
    'unsupported charset': [{ ...plain, headers: headers({ 'Content-Type': 'text/plain; charset=unknown' }) }],
  })) {
    await t.test(name, async () => {
      const payload = { mimeType: 'multipart/mixed', headers: headers(review), parts };
      const draftWithParts = { ...reviewed, message: { ...reviewed.message, payload } };
      const service = harness([draftWithParts, draftWithParts], { approve: true });
      const read = await service.call('mail.read_draft', { draftId: version.draftId });
      assert.equal(read.structuredContent.sendReview, null);
      assert.equal(read.structuredContent.sendReviewUnavailable, reason);
      assert.deepEqual(service.approvals, []);
      const sent = await service.call('mail.send_draft', { ...version, ...review, body: 'Hello' });
      assert.equal(sent.isError, true);
      assert.equal(sent.content[0].text, reason);
      assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'GET']);
    });
  }
});

test('creates a single draft with all files shared through the host', async () => {
  const refs = [{ fileId: 'f1', fileName: 'one.txt' }, { fileId: 'f2', fileName: 'two.txt' }];
  const shared = new Map([['f1', { name: 'one.txt', mimeType: 'text/plain', bytes: Buffer.from('first') }],
    ['f2', { name: 'two.txt', mimeType: 'text/plain', bytes: Buffer.from('second') }]]);
  const requested = [];
  const files = { read: async (id, { maxBytes }) => {
    requested.push({ id, maxBytes });
    return shared.get(id);
  } };
  const payload = {
    mimeType: 'multipart/mixed', headers: headers(review), parts: [
      draftWithBody('Text for review').message.payload,
      ...[...shared.values()].map(file => ({ mimeType: file.mimeType, filename: file.name, body: { size: file.bytes.length } })),
    ],
  };
  const saved = { ...draft, message: { ...draft.message, payload } };
  const service = harness([{ emailAddress: account }, draft, saved], { approve: true, files });
  const tool = service.tools.find(tool => tool.name === 'mail.create_draft');
  assert.ok(tool.inputSchema.properties.files);
  const result = await service.call('mail.create_draft', {
    to: [recipient], subject: 'Status', body: 'Text for review', files: refs,
  });
  assert.deepEqual(service.seen.map(({ method }) => method), ['GET', 'POST', 'GET']);
  assert.match(service.seen[1].url.pathname, /\/drafts$/);
  assert.deepEqual(requested, [{ id: 'f1', maxBytes: 3 * 1024 * 1024 }, { id: 'f2', maxBytes: 3 * 1024 * 1024 - 5 }]);
  const raw = JSON.parse(service.seen[1].body).message.raw;
  const wire = Buffer.from(raw, 'base64url').toString();
  assert.ok(wire.includes(crlf("filename*=UTF-8''one.txt", 'Content-Transfer-Encoding: base64', '', 'Zmlyc3Q=')));
  assert.ok(wire.includes(crlf("filename*=UTF-8''two.txt", 'Content-Transfer-Encoding: base64', '', 'c2Vjb25k')));
  assert.equal(result.structuredContent.sendReview.body, 'Text for review');
  assert.equal(result.structuredContent.sendReview.attachments, '"one.txt" (text/plain, 5 bytes); "two.txt" (text/plain, 6 bytes)');

  const unavailable = harness([{ emailAddress: account }], { approve: true, files });
  const refusal = await unavailable.call('mail.create_draft', {
    to: [recipient], subject: 'Status', body: 'Text for review', files: [refs[0], { ...refs[1], fileId: 'unshared' }],
  });
  assert.equal(refusal.content[0].text, 'That file is not available to attach.');
  assert.deepEqual(unavailable.seen.map(({ method }) => method), ['GET']);
});

test('edits the plain-text body when an attachment appears first in the saved draft', async () => {
  const textFile = crlf('Content-Type: text/plain', 'Content-Disposition: attachment; filename="notes.txt"', '', 'Attachment');
  const initial = savedMail(multipart('multipart/mixed', 'outer', textFile, plainPartWire, pdfPart));
  const { result, wire } = await updateSaved(initial, { body: 'Changed  ' });
  const revised = crlf('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', 'Q2hhbmdlZCAg', '');
  assert.equal(result.isError, undefined);
  assert.equal(bodyOf(wire), bodyOf(initial.replace(plainPartWire, revised)));
});

test('a host-set file limit is stated in the tool text and enforced', async () => {
  const files = { read: async () => ({ name: 'a.bin', bytes: Buffer.alloc(11) }) };
  const service = harness([{ ...draft, message: { ...draft.message, raw: 'eA' } }], { approve: true, files, limits: { maxAttachmentBytes: 10, maxDraftFiles: 2 } });
  const describe = name => service.tools.find(tool => tool.name === name);
  assert.match(describe('mail.create_draft').description, /at most 2 files totaling 10 bytes/);
  assert.equal(describe('mail.create_draft').inputSchema.properties.files.maxItems, 2);
  assert.match(describe('mail.attach_file').description, /over the 10 byte limit/);
  const result = await service.call('mail.attach_file', { ...version, fileId: 'f1', fileName: 'a.bin' });
  assert.match(result.content[0].text, /attachment limit is 10 bytes/);
});

test('an attached email without a size shows the sum of its parts, or no size', async () => {
  const listed = async email => {
    const payload = { mimeType: 'multipart/mixed', headers: headers(review),
      parts: [{ mimeType: 'text/plain', filename: '', body: { size: 0 } }, email] };
    const service = harness([{ ...reviewed, message: { ...reviewed.message, payload } }]);
    return (await service.call('mail.read_draft', { draftId: 'd1' })).structuredContent.sendReview.attachments;
  };
  const email = { mimeType: 'message/rfc822', filename: 'note.eml', body: { size: 0 } };
  const parts = [{ mimeType: 'multipart/mixed', body: {}, parts: [{ mimeType: 'text/plain', body: { size: 5 } }, { mimeType: 'image/png', body: { size: 7 } }] }];
  assert.equal(await listed({ ...email, parts }), '"note.eml" (message/rfc822, 12 bytes)');
  assert.equal(await listed(email), '"note.eml" (message/rfc822)');
});

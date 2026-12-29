import assert from 'node:assert/strict';
import test from 'node:test';
import { simpleParser } from 'mailparser';
import { hasAlignedDmarc } from '../authentication.mjs';
import { emailCredential } from '../credential.mjs';
import { readEmailInbox, validCursor, withInbox } from '../inbox.mjs';
import { readInboundMessage, replyHeaders } from '../message.mjs';
import { createEmailTools } from '../rpc.mjs';
import { deliverEmail } from '../smtp.mjs';

const credential = JSON.stringify({
  address: 'owner@example.net',
  authservId: 'edge.example.net',
  imap: { host: 'imap.example.net', user: 'owner', password: 'fixture-password' },
  smtp: { host: 'smtp.example.net', user: 'owner', password: 'fixture-password', security: 'starttls' },
});
const config = emailCredential(credential);
const now = Date.parse('2026-12-18T10:20:00Z');
const signal = new AbortController().signal;
const peer = { chatId: 'sender@example.org', userId: 'sender@example.org' };

function fixtureMessage({ uid = 2, extra = [], body = 'approved\n\nOn Monday the owner wrote:\n> old', title = 'Review', at = now } = {}) {
  const source = Buffer.from([
    'Authentication-Results: edge.example.net; dmarc=pass header.from=example.org',
    'From: Sender <sender@example.org>',
    'To: owner@example.net',
    'Message-ID: <mail-' + uid + '@example.org>',
    'In-Reply-To: <parent@example.net>',
    'References: <old@example.net> <parent@example.net>',
    'Subject: ' + title,
    'Content-Type: text/plain; charset=utf-8',
    ...extra, '', body,
  ].join('\r\n'));
  return { uid, source, size: source.length, internalDate: new Date(at) };
}

function smtpDriver({ response, error } = {}) {
  const state = { opens: [] };
  const createTransport = options => {
    state.opens.push(options);
    return {
      verify: async () => { state.verified = true; },
      sendMail: async mail => {
        state.mail = mail;
        if (error) throw error;
        return response ?? { accepted: [mail.to.address], messageId: mail.messageId };
      },
      close: () => { state.closed = true; },
    };
  };
  return { state, createTransport };
}

function imapDriver(items, { searchError } = {}) {
  const state = { opens: [] };
  const client = {
    mailbox: { uidValidity: 43n, uidNext: 20 },
    on: () => {},
    connect: async () => { state.connected = true; },
    getMailboxLock: async (...args) => {
      state.lock = args;
      return { release: () => { state.released = true; } };
    },
    search: async (...args) => {
      state.search = args;
      if (searchError) throw searchError;
      return items.map(item => item.uid);
    },
    async *fetch(...args) {
      state.fetch = args;
      for (const item of items) {
        if (args[0].includes(item.uid)) yield item;
      }
    },
    close: () => { state.closed = true; },
  };
  const createClient = options => {
    state.opens.push(options);
    return client;
  };
  return { state, client, createClient };
}

test('requires TLS and checks the account configuration before network access', () => {
  assert.deepEqual(config.imap.tls, { minVersion: 'TLSv1.2', rejectUnauthorized: true });
  assert.equal(config.imap.port, 993);
  assert.equal(config.smtp.port, 587);
  assert.equal(config.smtp.requireTLS, true);
  const unsafe = credential.replace('starttls', 'plain');
  assert.throws(() => emailCredential(unsafe), { message: 'Invalid email account configuration.' });
});

test('admits only the configured top-level aligned DMARC pass', () => {
  assert.equal(hasAlignedDmarc('edge.example.net 1; dkim=pass (ignore; nested (comment)); dmarc/1=pass header.from="example.org"',
    'edge.example.net', 'example.org'), true);
  for (const header of [
    'untrusted.example.net; dmarc=pass header.from=example.org',
    'edge.example.net; dmarc=fail header.from=example.org',
    'edge.example.net; dmarc=pass header.from=other.example',
    'edge.example.net; dmarc=pass header.from=example.org header.from=other.example',
    'edge.example.net; dmarc=pass header.from=example.org; dmarc=pass header.from=example.org',
    'edge.example.net; dmarc=pass (header.from=example.org)',
    'edge.example.net; dmarc=pass header.from="example.org',
    'edge.example.net; dmarc=pass reason="fake; header.from=example.org"',
  ]) assert.equal(hasAlignedDmarc(header, 'edge.example.net', 'example.org'), false, header);
});

test('parses real MIME, strips quotes and keeps bounded reply metadata', async () => {
  const read = item => readInboundMessage({ item, config, parseMime: simpleParser, now });
  const first = await read(fixtureMessage());
  assert.deepEqual({ ...first, event: { ...first.event, id: undefined } }, {
    ...peer, text: 'approved',
    replyTo: { userId: 'owner@example.net', messageId: '<parent@example.net>' },
    event: {
      id: undefined,
      at: now,
      context: '{"id":"<mail-2@example.org>","references":["<old@example.net>","<parent@example.net>"],"subject":"Review"}',
    },
  });
  assert.match(first.event.id, /^[a-f0-9]{64}$/u);
  assert.equal((await read(fixtureMessage())).event.id, first.event.id);
  assert.notEqual((await read(fixtureMessage({ uid: 3 }))).event.id, first.event.id);
  const pairing = '/pair ' + 'a'.repeat(32);
  assert.equal((await read(fixtureMessage({ title: pairing, body: '' }))).text, pairing);
  assert.deepEqual(replyHeaders(first.event.context), {
    subject: 'Re: Review', inReplyTo: '<mail-2@example.org>',
    references: ['<old@example.net>', '<parent@example.net>', '<mail-2@example.org>'],
  });
});

test('filters automated, duplicate-header, stale and oversized text mail', async () => {
  const filtered = [
    { extra: ['Auto-Submitted: auto-generated'] },
    { extra: ['List-Id: dev.example.org'] },
    { extra: ['From: Other <other@example.org>'] },
    { extra: ['Message-ID: <another@example.org>'] },
    { at: now - 300_001 },
    { at: now + 60_001 },
    { body: 'x'.repeat(513) },
  ];
  const results = await Promise.all(filtered.map(args => readInboundMessage({
    item: fixtureMessage(args), config, parseMime: simpleParser, now,
  })));
  assert.deepEqual(results, filtered.map(() => undefined));
});

test('resumes an inbox across calls, sorts batches, handles validity changes and closes read-only connections', async () => {
  const items = [fixtureMessage({ uid: 4 }), fixtureMessage({ uid: 2 }),
    { ...fixtureMessage({ uid: 3 }), size: 200_000 }];
  const driver = imapDriver(items);
  const read = cursor => withInbox({ ...driver, config, signal }, (client, deadline) =>
    readEmailInbox({ client, deadline, config, cursor, parseMime: simpleParser, now }));
  const first = await read('43:1');
  assert.deepEqual(first.updates.map(update => update.cursor), ['43:2', '43:4']);
  assert.equal(first.checkpoint, '43:19');
  assert.deepEqual(driver.state.search, [
    { uid: '2:19', since: new Date(now - 86_400_000) }, { uid: true },
  ]);
  assert.deepEqual(driver.state.fetch[0], [2, 3, 4]);
  assert.equal(driver.state.fetch[1].source.maxLength, 131_072);
  assert.deepEqual(driver.state.lock, ['INBOX', { readOnly: true }]);
  assert.equal(driver.state.released, true);
  assert.equal(driver.state.closed, true);
  assert.equal(driver.state.opens[0].secure, true);
  assert.deepEqual((await read('42:19')).updates.map(update => update.cursor), ['43:2', '43:4']);
  assert.deepEqual(await read(first.checkpoint), { updates: [], checkpoint: '43:19', problem: false });
});

test('only advances to the last scanned UID when more than eight messages are pending', async () => {
  const items = Array.from({ length: 10 }, (_, index) => fixtureMessage({ uid: index + 1 }));
  const { client } = imapDriver(items);
  const first = await readEmailInbox({ client, deadline: signal, config, parseMime: simpleParser, now });
  assert.equal(first.updates.length, 8);
  assert.equal(first.checkpoint, '43:8');
  const second = await readEmailInbox({ client, deadline: signal, config, cursor: first.checkpoint, parseMime: simpleParser, now });
  assert.deepEqual(second.updates.map(update => update.cursor), ['43:9', '43:10']);
  assert.equal(second.checkpoint, '43:19');
});

test('preserves SMTP reply threading, explicit security, envelope identity and acceptance receipt', async () => {
  const driver = smtpDriver();
  const result = await deliverEmail({
    config, peer, text: 'approved', signal, ...driver, makeId: () => 'example-id',
    context: '{"id":"<in@example.org>","references":["<root@example.org>"],"subject":"Re: Review"}',
  });
  assert.deepEqual(result, { kind: 'delivered', messageId: '<example-id@mail.local>', confirmation: 'accepted' });
  const { signal: deadline, ...mail } = driver.state.mail;
  assert.equal(deadline.aborted, false);
  assert.deepEqual(mail, {
    from: { address: 'owner@example.net' }, to: { address: 'sender@example.org' },
    subject: 'Re: Review', text: 'approved', inReplyTo: '<in@example.org>',
    references: ['<root@example.org>', '<in@example.org>'],
    headers: { 'Auto-Submitted': 'auto-replied' },
    envelope: { from: 'owner@example.net', to: ['sender@example.org'] }, messageId: '<example-id@mail.local>',
  });
  assert.equal(driver.state.opens[0].requireTLS, true);
  assert.equal(driver.state.opens[0].disableFileAccess, true);
  assert.equal(driver.state.closed, true);
});

test('classifies refusal and uncertainty without trusting an unconfirmed SMTP acceptance', async () => {
  for (const [options, kind] of [
    [{ error: { responseCode: 450 } }, 'confirmed-no-effect'],
    [{ error: { responseCode: 550 } }, 'permanent-failure'],
    [{ error: { code: 'ETLS' } }, 'permanent-failure'],
    [{ error: { code: 'ETIMEDOUT' } }, 'uncertain'],
    [{ response: { accepted: [], messageId: '<example-id@mail.local>' } }, 'uncertain'],
  ]) {
    const driver = smtpDriver(options);
    assert.deepEqual(await deliverEmail({ config, peer, text: 'hello', signal, ...driver }), { kind });
    assert.equal(driver.state.closed, true);
  }
  const driver = smtpDriver();
  assert.deepEqual(await deliverEmail({
    config, peer, text: 'hello', context: '{"id":"bad","references":[]}', signal, ...driver,
  }), { kind: 'permanent-failure' });
  assert.deepEqual(driver.state.opens, []);
});

test('checks both accounts and exposes a failed poll without advancing the cursor', async () => {
  const { createClient } = imapDriver([], { searchError: new Error('fixture-password') });
  const { state, createTransport } = smtpDriver();
  const tools = createEmailTools({ env: { EMAIL_INBOX_CREDENTIAL: credential },
    drivers: { createClient, createTransport, parseMime: simpleParser }, now: () => now });
  const [inspect, read] = tools;
  assert.deepEqual(await inspect.handler({ args: {}, ctx: { signal } }), { id: 'owner@example.net', label: 'owner@example.net' });
  assert.equal(state.verified, true);
  assert.deepEqual(await read.handler({ args: { cursor: '43:1' }, ctx: { signal } }),
    { updates: [], checkpoint: '43:1', problem: true });
});

test('MCP send needs a host-approved grant and refuses model-provided credentials', async () => {
  const { state, createTransport } = smtpDriver();
  const args = { peer, text: 'hello' };
  const sendTool = env => createEmailTools({ env, drivers: { createTransport } })
    .find(item => item.name === 'channel_deliver');
  const without = sendTool({ EMAIL_INBOX_CREDENTIAL: credential });
  assert.equal(without.annotations.readOnlyHint, false);
  assert.equal(without.inputSchema.additionalProperties, false);
  assert.equal(Object.hasOwn(without.inputSchema.properties, 'credential'), false);
  await assert.rejects(without.handler({ args: { ...args, credential }, ctx: { signal } }),
    { message: 'Invalid email account configuration.' });
  assert.deepEqual(state.opens, []);
  const approved = sendTool({ EMAIL_APPROVED_SEND_CREDENTIAL: credential });
  const result = await approved.handler({ args, ctx: { signal } });
  assert.equal(result.kind, 'delivered');
  await assert.rejects(approved.handler({ args, ctx: { signal } }),
    { message: 'An approved email delivery grant can only be used once.' });
  assert.equal(state.opens.length, 1);
  assert.equal(state.mail.headers['Auto-Submitted'], 'auto-generated');
  assert.equal(state.mail.text, 'hello');
});

test('bounds mailbox and SMTP operations when the host supplies no cancellation signal', async () => {
  const imap = imapDriver([]);
  const smtp = smtpDriver();
  const tools = createEmailTools({
    env: { EMAIL_INBOX_CREDENTIAL: credential, EMAIL_APPROVED_SEND_CREDENTIAL: credential },
    drivers: { createClient: imap.createClient, createTransport: smtp.createTransport, parseMime: simpleParser },
  });
  const [inspect, , deliver] = tools;
  assert.deepEqual(await inspect.handler({ args: {}, ctx: {} }), { id: 'owner@example.net', label: 'owner@example.net' });
  assert.equal(smtp.state.verified, true);
  const result = await deliver.handler({ args: { peer, text: 'reviewed' }, ctx: {} });
  assert.equal(result.kind, 'delivered');
  assert.equal(smtp.state.mail.text, 'reviewed');
  assert.equal(smtp.state.mail.signal.aborted, false);
});

test('uses configured sender headers for a new message and preserves the envelope', async () => {
  const configured = emailCredential(JSON.stringify({
    ...JSON.parse(credential), fromName: 'Service desk', defaultSubject: 'Service update',
  }));
  const driver = smtpDriver();
  assert.equal((await deliverEmail({ config: configured, peer, text: 'hello', signal, ...driver })).kind, 'delivered');
  assert.deepEqual(driver.state.mail.from, { address: config.address, name: 'Service desk' });
  assert.equal(driver.state.mail.subject, 'Service update');
  assert.equal(driver.state.mail.envelope.from, config.address);
  assert.throws(() => emailCredential(JSON.stringify({
    ...JSON.parse(credential), defaultSubject: 'Line\nbreak',
  })), /Invalid email account configuration/);
});

test('reads a bare UID cursor once, returns the full checkpoint and says it was unchecked', async () => {
  const items = [fixtureMessage({ uid: 2 }), fixtureMessage({ uid: 4 })];
  const read = cursor => readEmailInbox({ client: imapDriver(items).client, deadline: signal, config,
    cursor, parseMime: simpleParser, now });
  const resumed = await read('2');
  assert.deepEqual(resumed.updates.map(update => update.cursor), ['43:4']);
  assert.equal(resumed.checkpoint, '43:19');
  assert.match(resumed.notice, /could not be checked for a mailbox reset/);
  assert.equal(Object.hasOwn(await read(resumed.checkpoint), 'notice'), false);
  assert.deepEqual(await read(2), resumed);
  const rebuilt = await read('500');
  assert.deepEqual(rebuilt.updates.map(update => update.cursor), ['43:2', '43:4']);
  assert.match(rebuilt.notice, /reading started again/);
});

test('accepts only the full or bare UID cursor forms', async () => {
  const tools = createEmailTools({ env: { EMAIL_INBOX_CREDENTIAL: credential }, drivers: {} });
  const receive = tools.find(item => item.name === 'channel_receive');
  const [numeric, text] = receive.inputSchema.properties.cursor.anyOf;
  assert.deepEqual(numeric, { type: 'integer', minimum: 0, maximum: 9_999_999_999 });
  assert.equal(validCursor(7), true);
  const pattern = new RegExp(text.pattern);
  for (const cursor of ['7', '43:7']) assert.match(cursor, pattern);
  for (const cursor of ['', ':7', '43:', '43:7:1', '-1', '7.5', 'abc', '12345678901', -1, 7.5, 10_000_000_000]) {
    assert.equal(validCursor(cursor), false);
    await assert.rejects(receive.handler({ args: { cursor }, ctx: { signal } }), /Invalid inbox checkpoint\. Pass a checkpoint/);
  }
});

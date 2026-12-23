import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createMailboxInbox, openMailbox, type MailboxAddressState, type MailboxInboxMessage, type PeerMail } from '@jini-ai/daemon/live-chat/node';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'jini-inbox-'));
  const closers: (() => void)[] = [];
  let time = 1000;
  onTestFinished(() => {
    for (const close of closers) close();
    rmSync(directory, { recursive: true, force: true });
  });
  const raw = () => {
    const db = new DatabaseSync(join(directory, 'mail.sqlite'));
    closers.unshift(() => { if (db.isOpen) db.close(); });
    return db;
  };
  return {
    directory, raw, now: () => time, advance: (ms: number) => { time += ms; },
    inbox: (options: { heartbeatMs?: number } = {}) => {
      const inbox = createMailboxInbox({ directory, now: () => time, ...options });
      closers.push(() => inbox.close());
      return inbox;
    },
    open: (name: string, options: { transcript?: boolean } = {}) => {
      const box = openMailbox({ name, directory, now: () => time, ...options });
      closers.push(() => box.close());
      return box;
    },
  };
}

describe('daemon peer inbox', () => {
  it('exposes synchronous factory handles and inbox types through the public entry', () => {
    const f = fixture();
    const inbox = f.inbox();
    const state: MailboxAddressState = 'asleep';
    inbox.hold({ address: 'chat', state });
    f.open('sender').send({ to: 'chat', text: 'hello' });
    const messages: MailboxInboxMessage[] = inbox.pendingFor({ addresses: ['chat'] });
    const [message]: PeerMail[] = messages;
    expect(message).toMatchObject({ recipient: 'chat', sender: 'sender', text: 'hello' });
  });
  it('migrates a store created with the old schema in place, and again without error', () => {
    const f = fixture();
    const old = new DatabaseSync(join(f.directory, 'mail.sqlite'));
    old.exec(`CREATE TABLE peers(name TEXT PRIMARY KEY, lease TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE mail(
        id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, text TEXT NOT NULL,
        hops INTEGER NOT NULL, sent INTEGER NOT NULL, retry TEXT, parent TEXT,
        ack INTEGER DEFAULT 0, saved INTEGER DEFAULT 0, UNIQUE(sender, retry));`);
    old.prepare('INSERT INTO peers VALUES(?,?,?)').run('legacy', 'old-lease', 60_000);
    old.prepare('INSERT INTO mail(id,sender,recipient,text,hops,sent) VALUES(?,?,?,?,?,?)').run('m1', 'legacy', 'cli', 'from before', 1, 900);
    old.close();

    const cli = f.open('cli');
    const inbox = f.inbox();
    inbox.hold({ address: 'chat', state: 'asleep' });
    const db = f.raw();
    const columns = (table: string) => db.prepare(`PRAGMA table_info(${table})`).all().map(row => [row.name, row.dflt_value]);
    expect(columns('peers').map(([name]) => name)).toEqual(['name', 'lease', 'expires']);
    expect(columns('peer_state').map(([name]) => name)).toEqual(['name', 'lease', 'state']);
    expect(columns('mail')).toContainEqual(['automatic', '0']);
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['chat', 'cli', 'legacy'], asleep: ['chat'] });
    expect(cli.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [
      { id: 'm1', sender: 'legacy', text: 'from before', hops: 1, automatic: false },
    ] });
  });

  it('keeps peers writable by older servers that insert positionally, and ignores state left by a lapsed lease', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'chat', state: 'asleep' });
    const db = f.raw();
    // The exact statement earlier mailbox versions run when they register.
    db.prepare('INSERT INTO peers VALUES(?,?,?)').run('old-server', 'old-lease', f.now() + 45_000);
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['chat', 'cli', 'old-server'], asleep: ['chat'] });
    expect(cli.send({ to: 'old-server', text: 'still reachable' }).hops).toBe(1);

    // An older server only cleans `peers`, so the sleeping chat's state row outlives its lease.
    db.prepare("DELETE FROM peers WHERE name='chat'").run();
    db.prepare('INSERT INTO peers VALUES(?,?,?)').run('chat', 'old-lease-2', f.now() + 45_000);
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['chat', 'cli', 'old-server'], asleep: [] });
    expect(() => inbox.send({ from: 'chat', to: 'cli', text: 'not mine any more' })).toThrow(/does not hold the peer address chat/);
    f.advance(46_000);
    f.open('next');
    expect(db.prepare('SELECT count(*) AS n FROM peer_state').get()?.n).toBe(0);
  });

  it('counts only awake leases toward the 128-peer cap and caps sleeping chats separately', () => {
    const f = fixture();
    const inbox = f.inbox();
    // Another host's 200 sleeping chats and 126 awake sessions, written directly to keep the test fast.
    const seed = f.raw();
    const lease = seed.prepare("INSERT INTO peers VALUES(?, 'elsewhere', 1e12)");
    const asleep = seed.prepare("INSERT INTO peer_state VALUES(?, 'elsewhere', 'asleep')");
    seed.exec('BEGIN');
    for (let i = 0; i < 200; i++) { lease.run(`other-sleep-${i}`); asleep.run(`other-sleep-${i}`); }
    for (let i = 0; i < 126; i++) lease.run(`other-wake-${i}`);
    seed.exec('COMMIT');
    for (let i = 0; i < 3; i++) inbox.hold({ address: `sleep-${i}`, state: 'asleep' });
    inbox.hold({ address: 'wake-0', state: 'awake' });
    inbox.hold({ address: 'wake-1', state: 'awake' });
    expect(() => inbox.hold({ address: 'wake-128', state: 'awake' })).toThrow('The local peer list is full (128 awake peers). Close unused sessions and retry.');
    expect(() => f.open('cli')).toThrow(/peer list is full/);
    expect(() => inbox.hold({ address: 'sleep-0', state: 'awake' })).toThrow(/peer list is full/);
    inbox.hold({ address: 'sleep-3', state: 'asleep' });
    inbox.release({ address: 'wake-0' });
    inbox.hold({ address: 'sleep-0', state: 'awake' });

    const other = fixture();
    const crowded = other.inbox();
    const db = other.raw();
    const leaseElsewhere = db.prepare("INSERT INTO peers VALUES(?, 'elsewhere', 1e12)");
    const sleepElsewhere = db.prepare("INSERT INTO peer_state VALUES(?, 'elsewhere', 'asleep')");
    db.exec('BEGIN');
    for (let i = 0; i < 1024; i++) { leaseElsewhere.run(`held-${i}`); sleepElsewhere.run(`held-${i}`); }
    db.exec('COMMIT');
    expect(() => crowded.hold({ address: 'one-more', state: 'asleep' }))
      .toThrow('The local list of sleeping chats is full (1024). Close or delete unused chats and retry.');
    crowded.hold({ address: 'one-more', state: 'awake' });
  });

  it('lists sleeping chats as reachable peers and still delivers mail to them', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'chat-a', state: 'asleep' });
    inbox.hold({ address: 'chat-b', state: 'awake' });
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['chat-a', 'chat-b', 'cli'], asleep: ['chat-a'] });
    const { id } = cli.send({ to: 'chat-a', text: 'while you sleep' });
    expect(inbox.pendingFor({ addresses: ['chat-a'] })).toEqual([
      { id, recipient: 'chat-a', sender: 'cli', text: 'while you sleep', hops: 1, automatic: false },
    ]);
    inbox.hold({ address: 'chat-a', state: 'awake' });
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['chat-a', 'chat-b', 'cli'], asleep: [] });
  });

  it('refuses names held elsewhere, bad input, and sends from addresses it does not hold', () => {
    const f = fixture();
    f.open('cli');
    const inbox = f.inbox();
    expect(() => inbox.hold({ address: 'cli', state: 'awake' })).toThrow(/That peer name is in use/);
    expect(() => inbox.hold({ address: 'bad name', state: 'awake' })).toThrow(/1–96 letters/);
    expect(() => inbox.hold({ address: 'chat', state: 'dozing' as 'awake' })).toThrow('Set the address state to "awake" or "asleep".');
    expect(() => inbox.send({ from: 'chat', to: 'cli', text: 'hi' })).toThrow('This inbox does not hold the peer address chat. Call hold for it before sending.');
    expect(() => inbox.pendingFor({ addresses: [], perRecipient: 0 })).toThrow(/1 to 64/);
    expect(inbox.pendingFor({ addresses: ['cli', 'unknown'] })).toEqual([]);
  });

  it('renews every held lease with one interval, and takes back an expired lease unless another session took it', () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const f = fixture();
    const inbox = f.inbox({ heartbeatMs: 15_000 });
    for (const address of ['a', 'b', 'c']) inbox.hold({ address, state: address === 'c' ? 'asleep' : 'awake' });
    expect(vi.getTimerCount()).toBe(1);
    const db = f.raw();
    const expiries = () => db.prepare('SELECT name, expires FROM peers ORDER BY name').all().map(row => [row.name, row.expires]);
    f.advance(40_000);
    vi.advanceTimersByTime(15_000);
    expect(expiries()).toEqual([['a', 86_000], ['b', 86_000], ['c', 86_000]]);

    f.advance(60_000);
    const thief = f.open('b');
    expect(thief.call({ tool: 'list_peers', input: {} })).toMatchObject({ peers: ['b'] });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => { stderr.mockRestore(); });
    vi.advanceTimersByTime(15_000);
    expect(stderr).toHaveBeenCalledWith('[mailbox] Another session took the peer address b. Call hold again once it is free.\n');
    expect(thief.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'b', peers: ['a', 'b', 'c'], asleep: ['c'] });
    thief.send({ to: 'a', text: 'for a' });
    expect(inbox.pendingFor({ addresses: ['a', 'b'] }).map(m => m.recipient)).toEqual(['a']);
    expect(() => inbox.send({ from: 'b', to: 'a', text: 'not mine' })).toThrow(/does not hold the peer address b/);
  });

  it('bounds pending mail per recipient so one busy chat can not starve another', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'busy', state: 'asleep' });
    inbox.hold({ address: 'quiet', state: 'asleep' });
    for (let i = 0; i < 20; i++) cli.send({ to: 'busy', text: `busy ${i}` });
    cli.send({ to: 'quiet', text: 'quiet 0' });
    const batch = inbox.pendingFor({ addresses: ['busy', 'quiet'] });
    expect(batch.map(m => m.text)).toEqual([...Array.from({ length: 8 }, (_, i) => `busy ${i}`), 'quiet 0']);
    expect(inbox.pendingFor({ addresses: ['quiet', 'busy', 'busy'], perRecipient: 2 }).map(m => m.text)).toEqual(['busy 0', 'busy 1', 'quiet 0']);
  });

  it('never redelivers acknowledged mail through pendingFor or a later check_inbox on the same name', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'chat', state: 'awake' });
    const first = cli.send({ to: 'chat', text: 'one' });
    const second = cli.send({ to: 'chat', text: 'two' });
    expect(inbox.pendingFor({ addresses: ['chat'] }).map(m => m.id)).toEqual([first.id, second.id]);
    inbox.ack({ address: 'chat', ids: [first.id] });
    expect(inbox.pendingFor({ addresses: ['chat'] }).map(m => m.id)).toEqual([second.id]);
    inbox.release({ address: 'chat' });
    inbox.ack({ address: 'chat', ids: [second.id] });
    const agent = f.open('chat');
    expect(agent.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [] });
    expect(() => inbox.ack({ address: 'chat', ids: ['not an id'] })).toThrow(/array of message ids/);
  });

  it('stores automatic notices at the hop cap so neither an explicit nor an implicit reply can answer them', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'chat', state: 'asleep' });
    const request = cli.send({ to: 'chat', text: 'are you there?' });
    const notice = inbox.send({ from: 'chat', to: 'cli', text: 'Saved for the owner.', replyTo: request.id, automatic: true });
    expect(notice).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), hops: 4 });
    expect(cli.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [
      { id: notice.id, sender: 'chat', text: 'Saved for the owner.', hops: 4, automatic: true },
    ] });
    expect(() => cli.send({ to: 'chat', text: 'thanks', replyTo: notice.id }))
      .toThrow('That message is an automatic notice and can not be answered. Ask the owner to start a new exchange.');
    expect(() => cli.send({ to: 'chat', text: 'thanks' })).toThrow(/last message from that peer was an automatic notice/);
    f.advance(61_000);
    inbox.heartbeat();
    expect(cli.send({ to: 'chat', text: 'new exchange' }).hops).toBe(1);
    expect(() => inbox.send({ from: 'chat', to: 'cli', text: 'x', automatic: 'yes' as unknown as boolean })).toThrow('Set automatic to true or false.');
  });

  it('drops rows written directly to the store that fail validation, and never returns them again', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    const site = f.open('site', { transcript: true });
    inbox.hold({ address: 'chat', state: 'awake' });
    const db = f.raw();
    const insert = db.prepare('INSERT INTO mail(id,sender,recipient,text,hops,sent) VALUES(?,?,?,?,?,?)');
    const bad: [string, string, number][] = [
      ['peer', '', 1], ['peer', '   ', 1], ['peer', 'x'.repeat(4097), 1], ['bad name', 'hi', 1],
      ['', 'hi', 1], ['peer', 'hi', 0], ['peer', 'hi', 5], ['peer', 'hi', 1.5],
    ];
    for (const recipient of ['cli', 'chat', 'site']) {
      bad.forEach(([sender, text, hops], i) => insert.run(`${recipient}-bad-${i}`, sender, recipient, text, hops, 1000));
      for (let i = 0; i < 8; i++) insert.run(`${recipient}-pad-${i}`, 'peer', recipient, 'x'.repeat(4097), 1, 1000);
      insert.run(`${recipient}-good`, 'peer', recipient, 'x'.repeat(4096), 4, 1000);
    }
    const good = (recipient: string) => ({ id: `${recipient}-good`, sender: 'peer', text: 'x'.repeat(4096), hops: 4, automatic: false });
    expect(cli.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [good('cli')] });
    expect(inbox.pendingFor({ addresses: ['chat'] })).toEqual([{ ...good('chat'), recipient: 'chat' }]);
    expect(site.pending()).toEqual([good('site')]);
    const flags = db.prepare("SELECT DISTINCT ack, saved FROM mail WHERE id NOT LIKE '%-good'").all().map(row => [row.ack, row.saved]);
    expect(flags).toEqual([[1, 1]]);
    expect(db.prepare("SELECT count(*) AS n FROM mail WHERE id NOT LIKE '%-good'").get()?.n).toBe(48);
  });

  it('drops a row whose automatic flag is not 0 or 1, so a forged flag can not make a notice answerable', () => {
    const f = fixture();
    const inbox = f.inbox();
    inbox.hold({ address: 'chat', state: 'awake' });
    const db = f.raw();
    const insert = db.prepare('INSERT INTO mail(id,sender,recipient,text,hops,sent,automatic) VALUES(?,?,?,?,?,?,?)');
    for (const [i, automatic] of [2, -1, 'yes', 0.5].entries()) insert.run(`bad-${i}`, 'peer', 'chat', 'hi', 1, 1000, automatic);
    insert.run('notice', 'peer', 'chat', 'saved', 4, 1000, 1);
    insert.run('plain', 'peer', 'chat', 'hi', 1, 1000, 0);
    expect(inbox.pendingFor({ addresses: ['chat'] })).toEqual([
      { id: 'notice', recipient: 'chat', sender: 'peer', text: 'saved', hops: 4, automatic: true },
      { id: 'plain', recipient: 'chat', sender: 'peer', text: 'hi', hops: 1, automatic: false },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM mail WHERE id LIKE 'bad-%' AND ack=1 AND saved=1").get()?.n).toBe(4);
  });

  it('refuses mail to a released address as offline and ignores unknown releases', () => {
    const f = fixture();
    const inbox = f.inbox();
    const cli = f.open('cli');
    inbox.hold({ address: 'chat', state: 'awake' });
    cli.send({ to: 'chat', text: 'before' });
    inbox.release({ address: 'chat' });
    inbox.release({ address: 'chat' });
    inbox.release({ address: 'never-held' });
    expect(() => cli.send({ to: 'chat', text: 'after' })).toThrow(/offline/);
    expect(inbox.pendingFor({ addresses: ['chat'] })).toEqual([]);
  });

  it('drops an address on the next heartbeat when its release met a locked store, unless it was held again', () => {
    const f = fixture();
    const inbox = f.inbox();
    const terminal = f.open('terminal');
    inbox.hold({ address: 'chat-a', state: 'awake' });
    inbox.hold({ address: 'chat-b', state: 'awake' });
    const other = f.raw();
    other.exec('BEGIN IMMEDIATE');
    expect(() => inbox.release({ address: 'chat-a' })).toThrow('busy');
    expect(() => inbox.release({ address: 'chat-b' })).toThrow('busy');
    other.exec('ROLLBACK');
    inbox.hold({ address: 'chat-b', state: 'asleep' });
    inbox.heartbeat();
    expect(terminal.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'terminal', peers: ['chat-b', 'terminal'], asleep: ['chat-b'] });
  });

  it('releases every lease and its timer on close, and stays closed', () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const f = fixture();
    const cli = f.open('cli');
    const timersBefore = vi.getTimerCount();
    const inbox = f.inbox();
    inbox.hold({ address: 'a', state: 'awake' });
    inbox.hold({ address: 'b', state: 'asleep' });
    expect(vi.getTimerCount()).toBe(timersBefore + 1);
    inbox.close();
    inbox.close();
    expect(vi.getTimerCount()).toBe(timersBefore);
    expect(cli.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli', peers: ['cli'], asleep: [] });
    expect(() => inbox.hold({ address: 'a', state: 'awake' })).toThrow('This peer inbox is closed. Create a new inbox to reconnect.');
    expect(() => cli.send({ to: 'b', text: 'hi' })).toThrow(/offline/);
  });
});

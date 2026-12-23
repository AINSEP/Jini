import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mailboxInstallPlans, runMailbox, serveMailbox } from '../../bin/mailbox.js';
import { defaultPeerName, openMailbox } from '@jini-ai/daemon/live-chat/node';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'jini-mailbox-'));
  const boxes: ReturnType<typeof openMailbox>[] = [];
  let time = 1000;
  onTestFinished(() => {
    for (const box of boxes) box.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, advance: (ms: number) => { time += ms; }, open: (name: string) => {
    const box = openMailbox({ name, directory, now: () => time });
    boxes.push(box);
    return box;
  } };
}

function connect({ name, directory }: { name: string; directory: string }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = createInterface({ input: stdout });
  const done = serveMailbox({ name, directory, streams: { stdin, stdout } });
  let id = 0;
  async function request({ method, params }: { method: string; params: object }) {
    const line = once(lines, 'line');
    stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id: ++id, params }) + '\n');
    const response = JSON.parse((await line)[0]);
    expect(response.error).toBeUndefined();
    return response.result;
  }
  return {
    async start() {
      await request({ method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '1' } } });
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return request({ method: 'tools/list', params: {} });
    },
    async call({ tool, input = {} }: { tool: string; input?: object }) {
      const result = await request({ method: 'tools/call', params: { name: tool, arguments: input } });
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.content[0].text);
    },
    async close() { stdin.end(); await done; lines.close(); },
  };
}

describe('local mailbox', () => {
  it('uses separate client identities and the two user-level CLI plans', () => {
    const entry = '/path with spaces/serve.js';
    const plans = mailboxInstallPlans({ entry });
    expect(plans.map(plan => [plan.bin, ...plan.addArgv])).toEqual([
      ['claude', 'mcp', 'add', '--scope', 'user', 'jini-mailbox', '--', process.execPath, entry, 'mailbox', 'claude'],
      ['codex', 'mcp', 'add', 'jini-mailbox', '--', process.execPath, entry, 'mailbox', 'codex'],
    ]);
    expect(defaultPeerName({ client: 'codex', cwd: '/same' })).not.toEqual(defaultPeerName({ client: 'claude', cwd: '/same' }));
  });

  it('renews idle leases, disambiguates concurrent defaults and releases timers on close', () => {
    vi.useFakeTimers();
    const { directory } = fixture();
    const first = openMailbox({ name: 'cli', directory, unique: true });
    const second = openMailbox({ name: 'cli', directory, unique: true });
    try {
      vi.advanceTimersByTime(90_000);
      expect(second.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli-2', peers: ['cli', 'cli-2'], asleep: [] });
      first.close();
      expect(second.call({ tool: 'list_peers', input: {} })).toEqual({ self: 'cli-2', peers: ['cli-2'], asleep: [] });
    } finally {
      first.close();
      second.close();
      vi.useRealTimers();
    }
  });

  it('expires missed heartbeats and fences an old connection from a replacement', () => {
    const f = fixture();
    const first = f.open('claude');
    const codex = f.open('codex');
    const list = () => codex.call({ tool: 'list_peers', input: {} });
    expect(list()).toEqual({ self: 'codex', peers: ['claude', 'codex'], asleep: [] });
    expect(() => f.open('claude')).toThrow(/in use/);
    f.advance(30_000);
    codex.heartbeat();
    f.advance(16_000);
    expect(list()).toEqual({ self: 'codex', peers: ['codex'], asleep: [] });
    expect(() => codex.send({ to: 'claude', text: 'hi' })).toThrow(/offline/);
    f.open('claude');
    expect(() => first.heartbeat()).toThrow(/replaced/);
    first.close();
    expect(list()).toEqual({ self: 'codex', peers: ['claude', 'codex'], asleep: [] });
  });

  it('exchanges real stdio requests across independent servers with retry and recipient-only ack', async () => {
    const { directory } = fixture();
    const codex = connect({ name: 'codex', directory });
    const claude = connect({ name: 'claude', directory });
    try {
      const [catalog] = await Promise.all([codex.start(), claude.start()]);
      expect(catalog.tools.map((tool: { name: string }) => tool.name)).toEqual(['list_peers', 'send_message', 'check_inbox']);
      expect(await codex.call({ tool: 'list_peers' })).toEqual({ self: 'codex', peers: ['claude', 'codex'], asleep: [] });
      const request = { tool: 'send_message', input: { id: 'attempt', to: 'claude', text: 'hello' } };
      const sent = await codex.call(request);
      expect(await codex.call(request)).toEqual(sent);
      const ack = { tool: 'check_inbox', input: { ack: [sent.id] } };
      await codex.call(ack);
      const inbox = { tool: 'check_inbox' };
      expect(await claude.call(inbox)).toEqual({ messages: [{ sender: 'codex', id: sent.id, hops: 1, text: 'hello', automatic: false }] });
      const reply = await claude.call({ tool: 'send_message', input: { to: 'codex', replyTo: sent.id, text: 'hi' } });
      expect(await claude.call(ack)).toEqual({ messages: [] });
      expect(await codex.call(request)).toEqual({ ...sent, acknowledged: true });
      expect(await codex.call(inbox)).toEqual({ messages: [{ sender: 'claude', id: reply.id, hops: 2, text: 'hi', automatic: false }] });
    } finally { await Promise.all([codex.close(), claude.close()]); }
  });

  it('rejects loops even if a reply omits its parent, and never trusts client hop counts', () => {
    const f = fixture();
    const a = f.open('a');
    const b = f.open('b');
    const first = a.send({ to: 'b', text: 'one', id: 'one' });
    expect(() => a.send({ to: 'b', text: 'changed', id: 'one' })).toThrow(/fresh id/);
    expect(() => a.send({ to: 'b', text: 'two', replyTo: first.id })).toThrow(/own inbox/);
    b.send({ to: 'a', text: 'two', replyTo: first.id });
    a.send({ to: 'b', text: 'three' });
    const fourth = b.send({ to: 'a', text: 'four' });
    expect(fourth.hops).toBe(4);
    expect(() => a.send({ to: 'b', text: 'five', hops: 0 })).toThrow(/four hops/);
    expect(() => a.send({ to: 'b', text: 'five', replyTo: fourth.id })).toThrow(/four hops/);
  });

  it('retries an interrupted transcript save without losing mail to an early inbox check', () => {
    const f = fixture();
    const sender = f.open('sender');
    const site = openMailbox({ directory: f.directory, name: 'site', transcript: true, now: () => 1000 });
    try {
      const { id } = sender.send({ to: 'site', text: 'persist me' });
      const inbox = { tool: 'check_inbox', input: {} };
      expect(site.call(inbox)).toEqual({ messages: [] });
      const messages = [{ id, sender: 'sender', text: 'persist me', hops: 1, automatic: false }];
      expect(site.pending()).toEqual(messages);
      expect(site.pending()).toEqual(messages);
      site.saved({ id });
      expect(site.pending()).toEqual([]);
      expect(site.call(inbox)).toEqual({ messages });
      expect(site.call({ ...inbox, input: { ack: [id] } })).toEqual({ messages: [] });
    } finally { site.close(); }
  });

  it('preserves queued mail across reconnects and expires old messages', () => {
    const f = fixture();
    const a = f.open('a');
    const b = f.open('b');
    const text = 'x'.repeat(4096);
    expect(() => a.send({ to: 'b', text: text + 'x' })).toThrow(/4096/);
    const result = a.send({ to: 'b', text });
    b.close();
    const replacement = f.open('b');
    expect(replacement.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [{ id: result.id, sender: 'a', hops: 1, text, automatic: false }] });
    f.advance(86_400_000);
    replacement.heartbeat();
    expect(replacement.call({ tool: 'check_inbox', input: {} })).toEqual({ messages: [] });
  });
});

it('names the package to install when the daemon peer is missing', async () => {
  const absent = Object.assign(new Error("Cannot find package '@jini-ai/daemon' imported from mailbox.js"), { code: 'ERR_MODULE_NOT_FOUND' });
  await expect(runMailbox({ client: 'codex' }, { importStore: () => Promise.reject(absent) })).rejects.toMatchObject({
    code: 'MCP_MAILBOX_DAEMON_UNAVAILABLE',
    message: 'Local peer mailbox could not load @jini-ai/daemon. It is not installed. Install @jini-ai/daemon to enable this feature.',
  });
});

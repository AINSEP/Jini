import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { calendarOAuthProxyTools } from '../providers/remote/oauth-proxy.mjs';

const timeMin = '2026-12-19T09:00:00-08:00';
const timeMax = '2026-12-19T13:00:00-08:00';
const credential = 'calendar-unit-fixture';

test('the proxy forwards the host credential only to Google and asks for sign-in after a 401', async () => {
  const [, call] = calendarOAuthProxyTools({ takeWriteApproval: () => false });
  const result = await call.handler({
    args: { tool: 'calendar.listEvents', credential, args: { timeMin, timeMax } },
    ctx: {
      async fetchImpl(url, init) {
        assert.equal(url.origin, 'https://www.googleapis.com');
        assert.equal(url.pathname, '/calendar/v3/calendars/primary/events');
        assert.equal(init.headers.authorization, 'Bearer ' + credential);
        return new Response(null, { status: 401 });
      },
    },
  });
  assert.deepEqual(result.structuredContent, { signInRequired: true });
  assert.ok(!JSON.stringify(result).includes(credential));
});

test('a host grant for one named write cannot be used on another action or used twice', async () => {
  let grant = 'calendar.createEvent';
  const [, call] = calendarOAuthProxyTools({
    takeWriteApproval(name) {
      if (name !== grant) return false;
      grant = undefined;
      return true;
    },
  });
  const requests = [];
  const ctx = { async fetchImpl(url, { body, method }) {
    requests.push([url.pathname, method]);
    const data = JSON.parse(body);
    return Response.json({ ...data, etag: '"fixture"' }, { status: 200 });
  } };
  const args = {
    calendarId: 'primary', eventId: 'abcde', title: 'Review', start: timeMin, end: timeMax, sendUpdates: 'none',
  };
  const invoke = tool => call.handler({ args: { credential, tool, args }, ctx });
  assert.equal((await invoke('calendar.updateEvent')).structuredContent.value.isError, true);
  assert.equal((await invoke('calendar.createEvent')).structuredContent.value.structuredContent.status, 'created');
  assert.equal((await invoke('calendar.createEvent')).structuredContent.value.isError, true);
  assert.deepEqual(requests, [['/calendar/v3/calendars/primary/events', 'POST']]);
});

test('stdio performs the proxy handshake, advertises dotted names and drafts without a token', { timeout: 20_000 }, async t => {
  const entry = fileURLToPath(new URL('../oauth-proxy.mjs', import.meta.url));
  const moduleUrl = new URL('../../../mcp/dist/index.js', import.meta.url).href;
  const child = spawn(process.execPath, [entry], { env: { JINI_PLUGIN_MCP_MODULE: moduleUrl } });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  t.after(async () => {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 3000);
    const [code] = await closed.finally(() => clearTimeout(timeout));
    assert.equal(code, 0, stderr);
  });
  let sequence = 0;
  const send = payload => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  async function request(method, params) {
    const id = ++sequence;
    send({ id, method, params });
    const { value, done } = await lines.next();
    assert.equal(done, false, stderr);
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  }

  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  send({ method: 'notifications/initialized' });
  const { tools } = await request('tools/list');
  assert.deepEqual(tools.map(tool => tool.name), ['proxy_list', 'proxy_call']);
  const list = await request('tools/call', { name: 'proxy_list', arguments: { credential } });
  assert.deepEqual(list.structuredContent.value.map(tool => tool.name), [
    'calendar.listEvents', 'calendar.freeBusy', 'calendar.proposeEvent', 'calendar.createEvent', 'calendar.updateEvent',
  ]);
  const drafted = await request('tools/call', { name: 'proxy_call', arguments: {
    tool: 'calendar.proposeEvent', args: { title: 'Review', start: timeMin, end: timeMax },
  } });
  assert.equal(drafted.structuredContent.value.structuredContent.draft.title, 'Review');
  const unsigned = await request('tools/call', { name: 'proxy_call', arguments: { tool: 'calendar.listEvents' } });
  assert.deepEqual(unsigned.structuredContent, { signInRequired: true });
});

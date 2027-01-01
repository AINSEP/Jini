#!/usr/bin/env node
const assert = require('node:assert/strict');

const model = 'opencode/fixture-free';
const [command, ...args] = process.argv.slice(2);
const emit = frame => process.stdout.write(JSON.stringify(frame) + '\n');

async function postRpc(url, headers, method, params, id) {
  const response = await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) }),
  });
  assert.equal(response.ok, true, method);
  return response;
}

async function callScopedTool(bridge) {
  const headers = {
    ...bridge.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
  };
  const initialized = await postRpc(bridge.url, headers, 'initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'opencode-fixture', version: '1.0.0' },
  }, 1);
  const session = initialized.headers.get('mcp-session-id');
  assert.ok(session);
  await initialized.text();
  headers['mcp-session-id'] = session;
  headers['mcp-protocol-version'] = '2025-03-26';
  await postRpc(bridge.url, headers, 'notifications/initialized', {});
  const called = await postRpc(bridge.url, headers, 'tools/call', {
    name: 'execute_delegated_tool', arguments: { toolId: 'fixture.lookup', input: { key: 'free' } },
  }, 2);
  const body = await called.text();
  const data = body.split('\n').find(line => line.startsWith('data: '));
  const result = JSON.parse(data ? data.slice(6) : body).result;
  assert.equal(result.isError, undefined);
  assert.match(JSON.stringify(result.content), /scoped fixture value/u);
  return result.content;
}

async function run() {
  if (command === '--version') return console.log('1.17.10');
  if (command === 'models') return console.log(model);
  if (args.includes('--help')) return console.log('Options: --dangerously-skip-permissions');
  assert.equal(command, 'run');
  assert.deepEqual(args, ['--format', 'json', '-m', model, '--print-logs']);
  assert.equal(process.env.OPENCODE_DISABLE_PROJECT_CONFIG, 'true');
  assert.equal(process.env.OPENCODE_PID, undefined);
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(Object.keys(config.mcp), ['jini']);
  assert.equal(config.mcp.jini.type, 'remote');
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  // A turn that never ends by itself, for the shutdown case.
  if (prompt.trim() === 'Wait for shutdown') return new Promise(() => setInterval(() => {}, 1_000));
  assert.equal(prompt.trim(), 'Run the scoped fixture lookup');
  emit({ type: 'step_start', sessionID: 'fixture-opencode-session' });
  const output = await callScopedTool(config.mcp.jini);
  emit({ type: 'tool_use', sessionID: 'fixture-opencode-session',
    part: { callID: 'lookup', tool: 'jini_execute_delegated_tool', state: { status: 'completed', output } } });
  emit({ type: 'text', part: { text: 'OpenCode fixture completed.' } });
  emit({ type: 'step_finish', part: { reason: 'stop', tokens: { input: 3, output: 2 } } });
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

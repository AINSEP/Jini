import { createInterface } from 'node:readline';

// Test-only executable peer, independent of the client's routing helpers. Stderr is
// the receipt log so tests can inspect frames after both pipes have closed.
const scenario = process.argv[2];
let promptId;
let modelReady = false;
const write = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const reply = (frame) => write({ id: frame.id, result: {} });

function initialize({ frame }) {
  const capabilities = {
    ...(scenario === 'unsupported' ? {} : { loadSession: scenario !== 'resume-only' }),
    ...(scenario.startsWith('resume') ? { sessionCapabilities: { resume: {} } } : {}),
  };
  write({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: capabilities } });
}

function session({ frame }) {
  let model = {};
  if (scenario === 'unsupported') model = { models: { currentModelId: 'old' } };
  if (scenario === 'legacy-model' || scenario === 'id-free-error') {
    model = { models: { currentModelId: 'old', availableModels: [
      { modelId: 'old', name: 'Default' }, { modelId: 'chosen-model', name: 'Chosen model' },
    ] } };
  }
  if (scenario === 'id-free-error' || scenario === 'model-method-missing') {
    model = { ...model, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'old', options: [
      { value: 'old', name: 'Default' }, { value: 'chosen-model', name: 'Chosen model' },
    ] }] };
  }
  write({ id: frame.id, result: { ...model, ...(frame.method === 'session/new' ? { sessionId: 'session-1' } : {}) } });
}

function prompt({ frame }) {
  promptId = frame.id;
  if (['id-free-error', 'legacy-model'].includes(scenario) && !modelReady) {
    write({ id: frame.id, error: { code: -32001, message: 'Prompt arrived before model acknowledgement' } });
    return;
  }
  if (scenario === 'cancel') {
    write({ id: 'permission-1', method: 'session/request_permission', params: {
      sessionId: 'session-1', toolCall: { toolCallId: 'tool-1', title: 'Read file' },
      options: [{ optionId: 'once', kind: 'allow_once' }],
    } });
    return;
  }
  if (scenario === 'unknown') {
    write({ id: 'agent-request', method: 'fs/read_text_file', params: { path: '/fixture' } });
    return;
  }
  if (scenario.startsWith('usage')) {
    const cost = scenario === 'usage-no-cost' ? {} : { cost: {
      amount: 0.045, currency: scenario === 'usage-credits' ? 'credits' : 'USD',
    } };
    write({ method: 'session/update', params: { sessionId: 'session-1', update: {
      sessionUpdate: 'usage_update', used: 53000, size: 200000, ...cost,
    } } });
  }
  write({ id: frame.id, result: { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 2 } } });
}

function receive({ frame }) {
  process.stderr.write(`${JSON.stringify(frame)}\n`);
  if (frame.method === 'initialize') return initialize({ frame });
  if (['session/new', 'session/load', 'session/resume'].includes(frame.method)) return session({ frame });
  if (frame.method === 'session/set_model' && scenario === 'legacy-model') {
    modelReady = frame.params.modelId === 'chosen-model';
    return reply(frame);
  }
  if (frame.method === 'session/set_model' || (frame.method === 'session/set_config_option' && scenario === 'model-method-missing')) {
    write({ id: frame.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (frame.method === 'session/set_config_option') {
    // The barrier prevents a premature prompt from hiding behind a later ack
    // delivered in the same stdout chunk as this uncorrelated error.
    write({ error: { code: -32603, message: 'Uncorrelated protocol error' }, result: {} });
    write({ id: 'barrier', method: 'fixture/barrier' });
    return;
  }
  if (frame.id === 'barrier') { modelReady = true; reply({ id: 3 }); return; }
  if (frame.method === 'session/prompt') return prompt({ frame });
  if (frame.id === 'agent-request') write({ id: promptId, result: { stopReason: 'end_turn' } });
}

createInterface({ input: process.stdin }).on('line', (line) => receive({ frame: JSON.parse(line) }));

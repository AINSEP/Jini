import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import type { AgentHarnessEvent } from '../src/contracts.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-attachment-tests';
// A one-pixel PNG.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const attachments = [
  { name: 'pixel.png', mediaType: 'image/png', data: png },
  { name: 'table.csv', mediaType: 'text/csv', data: Buffer.from('city,total\nOslo,7').toString('base64') },
];

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} sends images and text files, and names a file the model cannot take`, { timeout: 60_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-attachment-test-'));
    const requests: ModelRequest[] = [];
    const server = await fakeOpenAI(() => ({ text: 'seen' }), request => requests.push(request));
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const run = async (imageInput: boolean, files: typeof attachments) => {
      const agent = create({ cwd, imageInput, provider: 'openai-compatible', model: 'fake-model', apiKey,
        baseUrl: server.baseUrl, loadUserConfig: false });
      const events: AgentHarnessEvent[] = [];
      try {
        return { ...await agent.run({ prompt: 'Read these', attachments: files, onEvent: event => events.push(event) }),
          errors: events.filter(event => event.payload.type === 'error').map(event => String(event.payload.message)) };
      } finally { await agent.dispose?.(); }
    };

    assert.equal((await run(true, attachments)).reason, 'done');
    const sent = JSON.stringify(requests.map(request => request.body.messages));
    assert.ok(sent.includes(`data:image/png;base64,${png}`));
    assert.match(sent, /pixel\.png/u);
    assert.match(sent, /table\.csv[^]*text\/csv[^]*Oslo,7/u);

    const before = requests.length;
    const blind = await run(false, attachments);
    assert.equal(blind.reason, 'error');
    assert.match(blind.errors.join(), /cannot read images.*pixel\.png/u);
    const archive = await run(true, [{ name: 'files.zip', mediaType: 'application/zip', data: 'AA==' }]);
    assert.match(archive.errors.join(), /files\.zip \(application\/zip\) cannot be sent/u);
    assert.equal(requests.length, before);
  });
}

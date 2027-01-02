/** Copied into an empty consumer: the calls an app makes after installing only @jini-ai/agent-harness. */
import { execFileSync } from 'node:child_process';
import { bundledOpenCode, createAgentHarness } from '@jini-ai/agent-harness/opencode';

const [baseUrl, apiKey] = process.argv.slice(2);
const version = execFileSync(bundledOpenCode(), ['--version'], { encoding: 'utf8' }).trim();
const agent = createAgentHarness({
  provider: 'openai-compatible', model: 'fake-model', baseUrl, apiKey, loadUserConfig: false,
});
let text = '';
try {
  const { reason } = await agent.run({ prompt: 'Hello', onEvent({ payload }) {
    if (payload.type === 'text_delta') text += payload.delta;
  } });
  console.log(JSON.stringify({ version, reason, text }));
} finally {
  await agent.dispose?.();
}

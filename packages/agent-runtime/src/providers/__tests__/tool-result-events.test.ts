import { describe, expect, it } from 'vitest';
import { executeAnthropicToolCalls } from '../anthropic-messages.js';
import { executeGoogleToolCalls } from '../google-messages.js';
import { executeOllamaToolCalls } from '../ollama-chat.js';
import { executeOpenAiToolCalls } from '../openai-chat-tool-results.js';

/** A published test card number beside a numeric record id and a UUID that look like one. */
const card = '4111 1111 1111 1111';
const raw = `{"id":4111111111111111,"ref":"41111111-1111-1111-1234-123456789012","card":"${card}"}`;
const masked = raw.replace(card, '[REDACTED:credit_card]');

const calls = [{ id: 'call-1', name: 'lookup', input: {} }];
const executeTool = async () => ({ content: raw });
const executePartsTool = async () => ({ content: [{ type: 'text' as const, text: raw }] });

type Seen = { type: string; content?: unknown };
function collect() {
  const events: Seen[] = [];
  return { events, onEvent: (event: Seen) => void events.push(event) };
}

describe('tool_result events from the provider tool loops', () => {
  it('masks cards in the Anthropic event and sends the model the original', async () => {
    const { events, onEvent } = collect();
    const blocks = await executeAnthropicToolCalls({ executeTool, calls, onEvent });
    expect(events.map((event) => event.content)).toEqual([masked]);
    expect(blocks.map((block) => block.content)).toEqual([raw]);
  });

  it('masks cards in the text parts of a structured result', async () => {
    const { events, onEvent } = collect();
    const blocks = await executeAnthropicToolCalls({ executeTool: executePartsTool, calls, onEvent });
    expect(events.map((event) => event.content)).toEqual([[{ type: 'text', text: masked }]]);
    expect(blocks.map((block) => block.content)).toEqual([[{ type: 'text', text: raw }]]);
  });

  it('masks cards in the OpenAI-compatible event and sends the model the original', async () => {
    const { events, onEvent } = collect();
    const outcome = await executeOpenAiToolCalls({ executeTool, calls, onEvent });
    expect(events.map((event) => event.content)).toEqual([masked]);
    expect(outcome.toolResultMessages.map((message) => message.content)).toEqual([raw]);
  });

  it('masks cards in the Google event and sends the model the original', async () => {
    const { events, onEvent } = collect();
    const outcome = await executeGoogleToolCalls({ executeTool, calls, onEvent });
    expect(events.map((event) => event.content)).toEqual([masked]);
    expect(JSON.stringify(outcome.functionResponseParts)).toContain(card);
  });

  it('masks cards in the Ollama event and sends the model the original', async () => {
    const { events, onEvent } = collect();
    const messages = await executeOllamaToolCalls({ executeTool, calls, onEvent });
    expect(events.map((event) => event.content)).toEqual([masked]);
    expect(messages.map((message) => message.content)).toEqual([raw]);
  });
});

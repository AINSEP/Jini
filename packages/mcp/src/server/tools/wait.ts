import { setTimeout } from 'node:timers/promises';
import { arg } from '@jini-ai/core';
import { defineMcpTool, type McpToolDef } from '../tool-protocol.js';

/** A bounded, cancellable pause shared by all MCP clients; no daemon call or shell process.
 * Long poll intervals use several calls, allowing the agent to check messages between waits. */
const purpose = 'Pause before checking a pending background job again.';
export const waitTool: McpToolDef = defineMcpTool({
  name: 'wait_for',
  purpose,
  description: [
    purpose,
    'Use when: A job is still pending and it is too soon to ask for its status again.',
    "Don't use when: You are ready to read the status. Call the job's status tool.",
    'Arguments: Use the number of seconds in poll_after_seconds if supplied. For waits longer than 60 seconds, pause in several calls. Use this tool in place of shell sleep.',
    'Returns: waitedSeconds after the pause. Ask for the job status after the wait.',
    'Side effects: Pauses this call without changing the background job.',
    'Fails when: The duration is outside the accepted range or the wait is cancelled.',
  ].join('\n'),
  inputExample: { seconds: 15 },
  metadata: { title: 'Wait before polling again', search: {
    keywords: 'wait pause sleep delay seconds polling pending background job retry timer',
    queries: [
      'Wait fifteen seconds before I check the job again.',
      'Pause until it is time to poll the background task.',
      'The response says to poll again in thirty seconds. Wait that long.',
    ],
  } },
  inputSchema: arg.object({ description: 'How long to wait before checking the job.', properties: {
    seconds: arg.number({ description: 'Seconds to pause. Repeat for longer intervals.' }, { minimum: 0, maximum: 60 }),
  } }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler({ args, ctx }) {
    // handleToolCall validates the duration before this handler is reached.
    const seconds = args['seconds'] as number;
    await setTimeout(seconds * 1000, undefined, { signal: ctx.signal });
    return { waitedSeconds: seconds };
  },
});

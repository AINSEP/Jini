import { createSlackConnector, InvalidChannelCredential } from './connector.mjs';
import { readFile } from 'node:fs/promises';

const schema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});

async function invokeConnector(getConnector, method, args, signal) {
  let connector;
  try {
    connector = getConnector();
  } catch (error) {
    // Credential validation happens before dispatch, so a rejected credential cannot have sent anything.
    if (method === 'deliver' && error instanceof InvalidChannelCredential) return { kind: 'permanent-failure' };
    throw error;
  }
  return connector[method](args, signal);
}

export function slackTools({ getConnector, approvedTool }) {
  let pendingApproval = approvedTool;
  function tool(name, description, inputSchema, method) {
    const readOnly = method !== 'deliver';
    return {
      name, description, inputSchema, annotations: { readOnlyHint: readOnly },
      argumentNormalization: { schemaInput: true },
      async handler({ args, ctx }) {
        // Only the parent host can supply this grant after matching the approved action.
        if (!readOnly) {
          if (pendingApproval !== name) throw new Error('Sending requires host approval.');
          pendingApproval = undefined;
        }
        const output = await invokeConnector(getConnector, method, args, ctx.signal);
        return { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) }] };
      },
    };
  }
  return [
    tool('channel_inspect',
      'Verify the linked Slack bot account and Socket Mode connectivity.\n' +
      'Use when: You need to confirm the configured Slack bot token and Socket Mode app token are valid before polling or sending messages.\n' +
      "Don't use when: You want to read incoming messages — use channel_receive instead. To send a message, use channel_deliver.\n" +
      'Arguments: None ({}).\n' +
      'Returns: { id, label } containing the verified Slack bot user ID and username/label.\n' +
      'Side effects: None — read-only calls to Slack auth.test and apps.connections.open.\n' +
      'Fails when: Throws Error `Enter Socket Mode app and bot tokens and a list of allowed channel IDs.` when the host credential is missing or malformed, or `Could not verify the bot and Socket Mode app.` when Slack auth or Socket Mode fails.\n' +
      'Keywords: verify slack, check bot, socket mode, slack connection\n' +
      'Example requests: "Check that my Slack bot is connected.", "Verify the Slack Socket Mode connection."',
      schema(), 'inspect'),
    tool('channel_receive',
      'Read buffered Slack direct and allowed-channel messages after an optional cursor.\n' +
      'Use when: You want to check for new incoming Slack messages collected by the Socket Mode listener.\n' +
      "Don't use when: You only want to verify bot credentials — use channel_inspect instead. To reply or send text, use channel_deliver.\n" +
      'Arguments: Optional cursor (integer) returns buffered messages after that cursor; omit to read from the start of the buffer.\n' +
      'Returns: { updates, problem } where updates lists buffered messages and problem is true if the Socket Mode connection is not yet ready.\n' +
      'Side effects: Starts and maintains the Socket Mode WebSocket listener on first call and acknowledges incoming Slack envelopes. Does not send any messages.\n' +
      'Fails when: Schema validation rejects a non-integer cursor; throws Error `Enter Socket Mode app and bot tokens and a list of allowed channel IDs.` if the host credential is missing or malformed.\n' +
      'Keywords: receive slack, read messages, slack inbox, poll channel\n' +
      'Example requests: "Check for new Slack messages.", "Read any direct messages the Slack bot received."',
      schema({ cursor: { type: 'integer' } }), 'receive'),
    tool('channel_deliver',
      'Send approved plain text to a Slack direct message or allowed channel peer.\n' +
      'Use when: The host has approved sending a message and you have the target peer chatId/userId and message text.\n' +
      "Don't use when: You want to read incoming messages — use channel_receive instead. To verify the bot connection, use channel_inspect.\n" +
      'Arguments: peer ({ chatId, userId }, required — chatId must be a direct message ID or configured allowed channel ID), text (required non-blank string, up to 1800 characters); optional context (Slack thread_ts timestamp to reply in thread) and requestReply (accepted as a boolean but ignored by this adapter).\n' +
      'Returns: Delivery disposition: { kind: \'delivered\', messageId, confirmation: \'accepted\' }, { kind: \'confirmed-no-effect\' } (rate limited), { kind: \'permanent-failure\' } (invalid stored credential, invalid peer/text or HTTP 400, 401, 403 or 404 or a recognized Slack rejection), or { kind: \'uncertain\' } (transport or unknown failure).\n' +
      'Side effects: Posts a plain-text Slack message (mrkdwn and link/media unfurls disabled) via chat.postMessage and consumes the single-use host write approval.\n' +
      'Fails when: Throws Error `Sending requires host approval.` when host approval is absent or already consumed,; Slack API/transport failures return structured kind dispositions.\n' +
      'Keywords: send slack, post message, reply slack, direct message\n' +
      'Example requests: "Send that update to the user on Slack.", "Reply in the Slack thread that the job finished."',
      schema({
      peer: { type: 'object', properties: { chatId: { type: 'string' }, userId: { type: 'string' } }, required: ['chatId', 'userId'] },
      text: { type: 'string' },
      requestReply: { type: 'boolean' },
      context: { type: 'string' },
    }, ['peer', 'text']), 'deliver'),
  ];
}

export async function serve() {
  // Only the host can select the runtime used by a detached connector archive.
  const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
  if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
  const { createMcpToolServer } = await import(moduleUrl);
  const manifest = JSON.parse(await readFile(new URL('./plugin.json', import.meta.url), 'utf8'));
  const credential = process.env.JINI_SLACK_CREDENTIAL;
  const approvedTool = process.env.JINI_SLACK_APPROVED_TOOL;
  delete process.env.JINI_SLACK_CREDENTIAL;
  delete process.env.JINI_SLACK_APPROVED_TOOL;
  let connector;
  const tools = slackTools({
    getConnector: () => connector ??= createSlackConnector({ credential }),
    approvedTool,
  });
  process.stdin.once('end', () => connector?.close());
  await createMcpToolServer({
    name: manifest.name, version: manifest.version, tools, resolveBaseUrl: () => 'http://localhost',
  }, { resultPaging: false }).run({});
}

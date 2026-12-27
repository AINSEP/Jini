import { createSignalConnector, InvalidChannelCredential } from './connector.mjs';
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

export function signalTools({ getConnector, approvedTool }) {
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
    tool(
      'channel_inspect',
      'Verify the linked Signal private messaging account and bridge mode.\n' +
      'Use when: You need to confirm the Signal bridge is running in normal or native mode and the configured account is registered.\n' +
      'Don\'t use when: You want to read incoming Signal messages — use channel_receive instead. To send a Signal message, use channel_deliver.\n' +
      'Arguments: None. Pass {} or omit input.\n' +
      'Returns: { id, label } where id is the account UUID (or configured identifier) and label is the linked phone number or id.\n' +
      'Side effects: None — read-only; calls /v1/about and /v1/accounts on the Signal bridge.\n' +
      'Fails when: Throws "Enter a valid bridge origin and linked account credential." for invalid credentials, or "Could not verify a linked account in normal or native mode." when the bridge is unreachable, in an unsupported mode or missing the linked account.\n' +
      'Keywords: verify signal, check signal account, signal connection, messaging status\n' +
      'Example requests: "Check if my Signal account is connected.", "Verify the Signal bridge is working."',
      schema(), 'inspect',
    ),
    tool(
      'channel_receive',
      'Read and acknowledge buffered direct text messages from Signal.\n' +
      'Use when: You want to poll incoming direct Signal text messages (up to 8 per call) and acknowledge previously processed messages via cursor.\n' +
      'Don\'t use when: You want to verify the Signal bridge connection — use channel_inspect instead. To send a message, use channel_deliver.\n' +
      'Arguments: Optional safe integer cursor acknowledging buffered messages up to and including that cursor before reading the next batch.\n' +
      'Returns: { updates: [{ cursor, message: { chatId, userId, text, replyTo?, event } }], problem } where problem is true if the latest bridge poll failed.\n' +
      'Side effects: Advances the in-memory inbox acknowledgement cursor and may poll /v1/receive on the bridge (which drains bridge-queued messages into the local buffer). Sends no outbound messages.\n' +
      'Fails when: Throws "Enter a valid bridge origin and linked account credential." if credentials are invalid; bridge poll failures set problem: true rather than throwing.\n' +
      'Keywords: read signal messages, check signal inbox, incoming direct messages, signal poll\n' +
      'Example requests: "Check for new Signal messages.", "Read the direct messages I received on Signal."',
      schema({ cursor: { type: 'integer' } }), 'receive',
    ),
    tool(
      'channel_deliver',
      'Send approved plain text to a Signal private messaging peer.\n' +
      'Use when: The host has granted approval for this write and you need to send a direct Signal text message to an identifiable peer.\n' +
      'Don\'t use when: You want to read incoming Signal messages — use channel_receive instead. To check account status, use channel_inspect.\n' +
      'Arguments: peer requires { chatId, userId } set to the same recipient E.164 phone number or UUID; text is required (non-blank, up to 1800 chars); optional requestReply boolean and context string are accepted but ignored.\n' +
      'Returns: { kind: "delivered", messageId, confirmation: "accepted" }, { kind: "confirmed-no-effect" } (HTTP 429), { kind: "permanent-failure" } (invalid stored credential, invalid peer/text or HTTP 401/403/404), or { kind: "uncertain" } (transport error or non-201/invalid timestamp).\n' +
      'Side effects: Consumes the single-use host approval and posts a direct Signal message via /v2/send.\n' +
      'Fails when: Throws "Sending requires host approval." if no matching approval grant is available,; delivery rejections or transport errors return a structured kind instead of throwing.\n' +
      'Keywords: send signal message, text on signal, message peer, reply signal\n' +
      'Example requests: "Send a Signal message to Alex.", "Reply to them on Signal."',
      schema({
        peer: { type: 'object', properties: { chatId: { type: 'string' }, userId: { type: 'string' } }, required: ['chatId', 'userId'] },
        text: { type: 'string' },
        requestReply: { type: 'boolean' },
        context: { type: 'string' },
      }, ['peer', 'text']), 'deliver',
    ),
  ];
}

export async function serve() {
  // Only the host can select the runtime used by a detached connector archive.
  const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
  if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
  const { createMcpToolServer } = await import(moduleUrl);
  const manifest = JSON.parse(await readFile(new URL('./plugin.json', import.meta.url), 'utf8'));
  const credential = process.env.JINI_SIGNAL_CREDENTIAL;
  const approvedTool = process.env.JINI_SIGNAL_APPROVED_TOOL;
  delete process.env.JINI_SIGNAL_CREDENTIAL;
  delete process.env.JINI_SIGNAL_APPROVED_TOOL;
  let connector;
  const tools = signalTools({
    getConnector: () => connector ??= createSignalConnector({ credential }),
    approvedTool,
  });
  await createMcpToolServer({
    name: manifest.name, version: manifest.version, tools, resolveBaseUrl: () => 'http://localhost',
  }, { resultPaging: false }).run({});
}

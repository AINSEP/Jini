// Resolve the MCP runtime installed by the host, including detached plugin archives.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

const identifier = { type: 'string', minLength: 1, maxLength: 128 };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

function tool(name, description, inputSchema, readOnlyHint, operation) {
  return {
    name, description, inputSchema, annotations: { readOnlyHint },
    async handler({ args, ctx }) {
      const result = await operation(args, ctx.signal);
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  };
}

/** Expose a scoped adapter over MCP without publishing vault or approval inputs. */
export function serve(channel, options) {
  const tools = [
    tool('channel_inspect',
      'Verify the connected Discord bot account.\n' +
      'Use when: You need to confirm the host Discord bot credential is valid and inspect the bot ID and username before reading or sending messages.\n' +
      "Don't use when: You want to read incoming messages — use channel_receive instead. To send a reply, use channel_deliver.\n" +
      'Arguments: None ({}).\n' +
      'Returns: { id, label } containing the verified Discord bot user ID and username.\n' +
      'Side effects: None — read-only GET request to Discord /api/v10/users/@me.\n' +
      'Fails when: Throws Error `Provide bot credentials through the host credential port.`, `Invalid bot token.`, `Provide up to 32 allowed channel IDs.`, or `The provider could not verify the bot.`.\n' +
      'Keywords: verify discord, check bot, discord connection, bot identity\n' +
      'Example requests: "Check that my Discord bot is connected.", "Verify the Discord bot credentials."',
      object({}), true, channel.inspect),
    tool('channel_receive',
      'Read buffered Discord direct and allowed-channel messages from the connected gateway.\n' +
      'Use when: You want to poll for new incoming Discord messages after an optional cursor.\n' +
      "Don't use when: You only want to verify the bot token — use channel_inspect instead. To send text back, use channel_deliver.\n" +
      'Arguments: Optional cursor (nonnegative safe integer) acknowledges buffered updates through that cursor and returns up to eight newer updates.\n' +
      'Returns: { updates, problem } where updates lists received messages and problem is true when the gateway is not ready, closed, or aborted.\n' +
      'Side effects: Opens and maintains a Discord Gateway v10 WebSocket session on first call (reopening if credentials or allowed channels change). Does not send any messages.\n' +
      'Fails when: Schema validation rejects a negative or non-integer cursor; throws Error `Provide bot credentials through the host credential port.`, `Invalid bot token.`, or `Provide up to 32 allowed channel IDs.`.\n' +
      'Keywords: receive discord, read messages, discord inbox, poll gateway\n' +
      'Example requests: "Check for new Discord messages.", "Read recent replies from the Discord bot."',
      object({ cursor: { type: 'integer', minimum: 0 } }), true, channel.receive),
    tool('channel_deliver',
      'Send approved plain text to a paired Discord peer or allowed channel.\n' +
      'Use when: You have the target peer chatId and userId and need the host to approve sending this text.\n' +
      "Don't use when: You want to read incoming messages — use channel_receive instead. To check bot connectivity, use channel_inspect.\n" +
      'Arguments: peer ({ chatId, userId }, required IDs, with dm: before a direct-message channel ID or a configured server channel ID for chatId), text (required string, 1-1800 characters); optional context (1-128 char message ID to reply to via message_reference) and requestReply (boolean).\n' +
      'Returns: Delivery disposition: { kind: \'delivered\', messageId, confirmation: \'accepted\' }, { kind: \'confirmed-no-effect\' } (HTTP 429 rate limit), { kind: \'permanent-failure\' } (invalid credentials/target, declined or missing approval, aborted signal, or HTTP 400/401/403/404/413), or { kind: \'uncertain\' } (transport error or unexpected response).\n' +
      'Side effects: Posts a Discord message (mentions disabled, embeds suppressed) via POST /channels/<channel>/messages after the host approval port approves the exact payload.\n' +
      'Fails when: Schema validation rejects missing/invalid peer, text (>1800 chars), or context; credential, approval, target, and Discord API/transport failures return structured kind dispositions.\n' +
      'Keywords: send discord, post message, reply discord, direct message\n' +
      'Example requests: "Send the status update to the user on Discord.", "Reply to that Discord message."',
      object({
      peer: object({ chatId: identifier, userId: identifier }, ['chatId', 'userId']),
      text: { type: 'string', minLength: 1, maxLength: 1800 },
      context: identifier,
      requestReply: { type: 'boolean' },
    }, ['peer', 'text']), false, channel.deliver),
  ];
  return createMcpToolServer({ name: 'discord', version: '1.0.0', tools, resolveBaseUrl: () => 'http://localhost' }, {
    ...options, resultPaging: false,
  });
}

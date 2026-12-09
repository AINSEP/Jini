/**
 * @module agentic/chat-capabilities
 *
 * What an outside caller may ask a chat pane to do. Each id names a product OUTCOME the pane
 * already supports — not a UI click — so a headless caller and an in-page one reach the same
 * result by the same name.
 *
 * Lives here rather than in a React package on purpose: a Node MCP server or HTTP route table
 * hosting this list must not drag a browser component graph into its process.
 *
 * Chat outcomes belong here; generic capability vocabulary belongs to @jini-ai/agentic so
 * non-chat consumers can use it independently of chat.
 */
import type { CapabilityDef } from '@jini-ai/core/contracts/capabilities';

/** The bounded, explicit set of chat-pane capabilities every transport surface hosts. */
export const CHAT_CAPABILITIES: readonly (CapabilityDef & Required<Pick<CapabilityDef, 'inputExample'>>)[] = [
  {
    id: 'chat.send_message',
    inputExample: { prompt: 'Summarize the current page.' },
    description:
      'Send a chat message to the currently selected agent, as if the user had typed it into the composer and pressed send.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', description: 'The message text to send.' } },
      required: ['prompt'],
      additionalProperties: false,
    },
    risk: 'write',
    // The one outcome here that is headless *in principle*: starting a run does not inherently need
    // a tab open, unlike "highlight this field".
    //
    // **No shipped execution path satisfies it headlessly yet.** `@jini-ai/daemon`'s
    // `createFrontendCapabilityRegistrations` — the only projection of this manifest into callable
    // tools — routes every capability, this one included, through the frontend session bound to the
    // run, so a run with no bound surface fails it with `no frontend is bound`. That path also does
    // not read `surface` at all (see its own "Deliberately NOT projected yet" note), so nothing
    // today is *advertised* differently because of this value.
    //
    // A server label alone does not establish headless eligibility; the live router still needs
    // a bound frontend until a genuinely headless send path exists.
    surface: 'server',
  },
  {
    id: 'chat.set_draft',
    inputExample: { text: 'Summarize the current page.' },
    description: 'Set the composer draft text without sending it.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Draft text to place in the composer.' } },
      required: ['text'],
      additionalProperties: false,
    },
    risk: 'write',
    surface: 'session',
  },
  {
    id: 'chat.select_agent',
    inputExample: { agentId: 'example-agent' },
    usageNotes: 'Use the ID of an available agent, not its display label.',
    description:
      'Switch which agent (and optionally model/reasoning level) the chat pane will use for the next message.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Id of an agent currently listed as available.' },
        model: { type: 'string', description: 'Optional model id, if the agent supports selecting one.' },
        reasoning: { type: 'string', description: 'Optional reasoning-effort level, if the agent supports one.' },
      },
      required: ['agentId'],
      additionalProperties: false,
    },
    risk: 'write',
    surface: 'session',
  },
  {
    id: 'chat.cancel_run',
    inputExample: {},
    description: 'Cancel the in-flight run, if the chat pane is currently streaming a response.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    risk: 'write',
    surface: 'session',
  },
  {
    id: 'chat.reset_conversation',
    inputExample: { confirm: true },
    usageNotes: 'Use only with explicit confirmation to discard the current conversation.',
    description:
      'DESTRUCTIVE. Clear the conversation back to its initial messages and reset the composer, discarding the visible transcript and cancelling any in-flight run. Requires explicit confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: {
          type: 'boolean',
          description: 'Must be true. Acknowledges that the current conversation will be discarded.',
        },
      },
      required: ['confirm'],
      additionalProperties: false,
    },
    risk: 'write',
    surface: 'session',
    requiresConfirmation: true,
  },
  {
    id: 'chat.set_working_directory',
    inputExample: { path: '/example/workspace' },
    usageNotes: 'Replace the example path verbatim with a value from chat.get_state recentDirectories.',
    description:
      "Switch the working directory the next run will use. The path MUST be one the user has already approved — read recentDirectories from chat.get_state and pass one of those values verbatim. Arbitrary paths are rejected; only the user can approve a new directory, through the host's native picker. Note that recentDirectories is empty until the user has opened that picker at least once this session, so this capability refuses every path until then.",
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: "One of the values in chat.get_state's recentDirectories, verbatim.",
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    risk: 'write',
    surface: 'session',
  },
  {
    id: 'chat.get_state',
    inputExample: {},
    description:
      "Read the chat pane's current state: activity, agent/model/reasoning selection, working directory, approved recent directories, and a summary of the conversation so far.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    risk: 'read',
    surface: 'session',
  },
];

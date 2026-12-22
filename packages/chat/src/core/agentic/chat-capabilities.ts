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
      'Send a chat message to the currently selected agent, as if the user had typed it into the composer and pressed send.\nUse when: You want to start or continue a conversation with the selected agent on the user\'s behalf.\nDon\'t use when: You only want to place text in the composer without sending it — use chat.set_draft instead.\nArguments: prompt is the message text to send; it must be non-empty, and the pane must not have a send blocker (such as an upload in progress or a pending queued action).\nReturns: {sent: true} once the message has been handed to the pane\'s guarded send.\nSide effects: Appends the user message to the conversation and starts an agent run, which may call tools and change app data.\nFails when: `"prompt" is required`; `cannot send: the prompt is empty`; `cannot send: <reason>` when the pane reports a sendBlocker; and a run with no bound frontend fails with `no frontend is bound`.\nKeywords: send message, chat, ask agent, reply, prompt\nExample requests: "Ask it to summarize this page.", "Send that message to the assistant."',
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
    description:
      'Set the composer draft text without sending it.\nUse when: You want to put text in the chat composer for the user to review or edit before sending.\nDon\'t use when: You want the message to be sent now — use chat.send_message instead.\nArguments: text is the draft text to place in the composer.\nReturns: {ok: true}.\nSide effects: Replaces the composer draft only; does not send the message or start a run.\nFails when: `"text" is required` when text is missing or empty, or shared capability schema validation rejects the input.\nKeywords: draft, compose, type message, prefill, not send\nExample requests: "Put this in the message box but don\'t send it.", "Draft a reply for me."',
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
      'Switch which agent (and optionally model/reasoning level) the chat pane will use for the next message.\nUse when: You need the next message handled by a different available agent, or a specific model or reasoning level the agent supports.\nDon\'t use when: You just want to send a message with the current selection — use chat.send_message instead.\nArguments: agentId is the ID of an available agent, not its display label; optional model and reasoning strings are ignored when empty.\nReturns: {ok: true}.\nSide effects: Changes the pane\'s selection for the next message only; does not send anything.\nFails when: `"agentId" is required`; `unknown agent "<agentId>" — this pane offers: <list>`; `agent "<agentId>" is not available on this machine`.\nKeywords: choose agent, switch model, select assistant, reasoning level\nExample requests: "Use the other assistant for this.", "Switch to the Codex agent."',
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
    description:
      'Cancel the in-flight run, if the chat pane is currently streaming a response.\nUse when: The agent is still working or streaming and you want to stop it.\nDon\'t use when: You want to clear the whole conversation — use chat.reset_conversation instead.\nArguments: None.\nReturns: {ok: true}.\nSide effects: Cancels the current run; the visible conversation stays in place.\nFails when: No dedicated refusal is thrown by the handler; malformed input (such as extra arguments) is rejected by the shared capability schema before the handler runs.\nKeywords: stop, cancel, halt, abort response, stop generating\nExample requests: "Stop the assistant, it\'s taking too long.", "Cancel the current answer."',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    risk: 'write',
    surface: 'session',
  },
  {
    id: 'chat.reset_conversation',
    inputExample: { confirm: true },
    usageNotes: 'Use only with explicit confirmation to discard the current conversation.',
    description:
      'DESTRUCTIVE. Clear the conversation back to its initial messages and reset the composer, discarding the visible transcript and cancelling any in-flight run. Requires explicit confirmation.\nUse when: The user explicitly asks to start over or clear the whole conversation and confirms it.\nDon\'t use when: You only want to stop the current response but keep the conversation — use chat.cancel_run instead.\nArguments: confirm must be true; it acknowledges that the current conversation will be discarded.\nReturns: {ok: true}.\nSide effects: Resets the composer and restores the pane’s initial messages, cancelling any in-flight run.\nFails when: `"confirm" must be true — resetting the conversation is destructive and needs explicit acknowledgement` when confirm is missing or not true; shared schema validation may also reject malformed input.\nKeywords: clear chat, start over, new conversation, reset, delete transcript\nExample requests: "Start a brand new conversation.", "Clear this chat and begin again."',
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
      "Switch the working directory the next run will use. The path MUST be one the user has already approved — read recentDirectories from chat.get_state and pass one of those values verbatim. Arbitrary paths are rejected; only the user can approve a new directory, through the host's native picker.\nUse when: The user wants the next run to work in another directory they already approved this session.\nDon't use when: You have not read the approved list yet — use chat.get_state first to get recentDirectories.\nArguments: path must be one of the exact values in chat.get_state's recentDirectories, verbatim.\nReturns: {ok: true}.\nSide effects: Changes the working directory used by the next run only.\nFails when: `\"path\" is required` when path is missing or empty; `path must be one of the already-approved recentDirectories from chat.get_state. A new directory can only be approved by the user through the host picker.` when the path is not in the approved list.\nKeywords: working directory, folder, project location, change folder\nExample requests: \"Work in my other project folder.\", \"Switch to the directory I picked earlier.\"",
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
      "Read the chat pane's current state: activity, agent/model/reasoning selection, working directory, approved recent directories, and a summary of the conversation so far.\nUse when: You need to know whether the pane can send, who is selected, the current or approved directories, the message count, or the last message summary.\nDon't use when: You want to change the draft, selection or working directory — use chat.set_draft, chat.select_agent or chat.set_working_directory instead.\nArguments: none required. To wait for a change instead of polling, pass sinceRevision (the revision from an earlier result) and waitMs (up to 25000); the call returns as soon as activity, selection, directories, send state or message count differs, or when waitMs passes. Streaming reply text alone does not count.\nReturns: revision, activity, selection, workingDirectory, recentDirectories, canSend, sendBlocker, messageCount, and lastMessage when present (role plus a content summary with content, truncated, originalLength); untrustedFields names ['lastMessage.content'].\nSide effects: None — read-only.\nFails when: Malformed input is rejected by the shared capability schema (`chat.get_state: ...`) or a routed call has `no frontend is bound`.\nKeywords: chat status, state, selected agent, current folder, can send\nExample requests: \"What's the chat doing right now?\", \"Which agent and folder are selected?\"",
    inputSchema: {
      type: 'object',
      properties: {
        sinceRevision: { type: 'string', description: 'The revision of an earlier chat.get_state result.' },
        waitMs: { type: 'number', description: 'How long to wait for the state to differ from sinceRevision, at most 25000.' },
      },
      additionalProperties: false,
    },
    risk: 'read',
    surface: 'session',
  },
];

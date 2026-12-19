import manifest from './plugin.json' with { type: 'json' };
import { bindMeetingTools } from './meeting-tools.mjs';

const text = { type: 'string', minLength: 1, maxLength: 230 };
const specs = [
  ['recording_start', 'Start a private microphone recording with user approval.', null],
  ['recording_status', 'Read the current state of microphone recording.', null, true],
  ['recording_stop', 'Stop capture and save the recording privately.', 'id'],
  ['recording_discard', 'Discard or trash a recording with user approval.', 'id'],
  ['recording_open', 'Open a recording or transcript by its document reference.', 'reference'],
  ['recording_prepare_review', 'Approve sharing a selected transcript with the current conversation.', 'reference'],
];

export function createMeetingsMcpServer({ createMcpToolServer, resolveContext, ...ports }) {
  const tools = bindMeetingTools(ports);
  return createMcpToolServer({
    name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost',
    tools: specs.map(([name, description, field, readOnlyHint = false]) => ({
      name, description, annotations: { readOnlyHint },
      inputSchema: { type: 'object', additionalProperties: false, properties: field ? { [field]: text } : {}, required: field ? [field] : [] },
      handler: async ({ args, ctx }) => tools[name](args, await resolveContext(ctx)),
    })),
  });
}

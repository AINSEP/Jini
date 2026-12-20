import manifest from './plugin.json' with { type: 'json' };
import { bindMeetingTools } from './meeting-tools.mjs';

const text = { type: 'string', minLength: 1, maxLength: 230 };
const specs = [
  ['recording_start',
    'Request permission to start a private microphone recording in the selected window.\n' +
    'Use when: The user asks to start recording audio for a meeting or voice note and a recording window is available.\n' +
    "Don't use when: You only want to check whether a recording is already active — use recording_status instead. To end an active recording, use recording_stop.\n" +
    'Arguments: None ({}).\n' +
    'Returns: { phase: "starting", id }. Use recording_status to check whether capture has started.\n' +
    'Side effects: Requests explicit user approval (start_microphone) and asks the confirmed window to begin microphone capture for the current conversationId.\n' +
    'Fails when: Throws Error `No recording window is available.`, `The meeting action was not approved.`, `The recording window changed after approval.`, `A microphone recording is already in progress.`, or `Open a recording window before starting the microphone.` Host context or capture errors can also propagate.\n' +
    'Keywords: start recording, record meeting, microphone capture, begin audio\n' +
    'Example requests: "Start recording this meeting.", "Turn on the microphone to record audio."',
    null],
  ['recording_status',
    'Read the current state of microphone recording.\n' +
    'Use when: You need to check whether a recording is currently active and inspect its status or ID before starting, stopping, or discarding.\n' +
    "Don't use when: You want to start or stop capture — use recording_start or recording_stop instead. To open a saved recording or transcript, use recording_open.\n" +
    'Arguments: None ({}).\n' +
    'Returns: The current recorder status object from recorder.status().\n' +
    'Side effects: None — read-only.\n' +
    'Fails when: Schema validation rejects unexpected properties, or recorder.status / resolveContext throws.\n' +
    'Keywords: recording status, is recording, microphone state, check capture\n' +
    'Example requests: "Is the meeting still being recorded?", "Check the current microphone recording status."',
    null, true],
  ['recording_stop',
    'Stop active microphone capture and save the recording privately.\n' +
    'Use when: A recording is running and the user wants to finish capturing and save it privately.\n' +
    "Don't use when: You want to delete or trash a recording instead of keeping it — use recording_discard instead. To check the current recording ID first, use recording_status.\n" +
    'Arguments: id is a required non-empty string (1-230 chars) identifying the active recording from recording_start or recording_status.\n' +
    'Returns: A saved state with phase, id, startedAt and file, or a failed state with phase and error. A repeated stop for the same saved recording returns its saved state.\n' +
    'Side effects: Requests the end of active capture and saves the audio privately if capture and storage succeed.\n' +
    'Fails when: Schema validation rejects missing/empty or >230-char id, or the handler throws `This recording is unavailable to stop.` when the active ID does not match or microphone permission is still pending. Host context errors can also propagate.\n' +
    'Keywords: stop recording, finish capture, save meeting audio, end recording\n' +
    'Example requests: "Stop recording the meeting and save it.", "End the current audio capture."',
    'id'],
  ['recording_discard',
    'Discard or trash a recording after explicit user approval.\n' +
    'Use when: The user asks to discard or move an active or saved recording to the trash.\n' +
    "Don't use when: You want to stop and keep the recording — use recording_stop instead.\n" +
    'Arguments: id is a required non-empty string (1-230 chars) identifying the recording to discard.\n' +
    'Returns: The recorder state after discarding or trashing the recording. Discarding the active recording returns { phase: "idle" }.\n' +
    'Side effects: Prompts for user approval (discard_recording) and discards/trashes the targeted recording if approved.\n' +
    'Fails when: Schema validation rejects missing/empty or >230-char id; throws Error `The meeting action was not approved.` if declined; `This recording is unavailable to discard.` for a missing or busy target, or `The recording changed after approval.` when the target changed. Storage and host context errors can also propagate.\n' +
    'Keywords: discard recording, delete audio, trash meeting recording, cancel recording\n' +
    'Example requests: "Discard that meeting recording.", "Trash the recording I just made."',
    'id'],
  ['recording_open',
    'Open a saved recording or transcript by its document reference.\n' +
    'Use when: You have a document reference for a meeting recording or transcript and want to open it in the host document viewer.\n' +
    "Don't use when: You need user approval to share a selected transcript into the current conversation — use recording_prepare_review instead. To inspect active capture state, use recording_status.\n" +
    'Arguments: reference is a required non-empty string (1-230 chars) identifying the recording or transcript document.\n' +
    'Returns: The result returned by documents.open({ reference, context }).\n' +
    'Side effects: Opens the referenced recording or transcript document in the host; does not grant transcript sharing to the conversation.\n' +
    'Fails when: Schema validation rejects missing/empty or >230-char reference, or documents.open / resolveContext throws.\n' +
    'Keywords: open recording, open transcript, view meeting notes, meeting document\n' +
    'Example requests: "Open the transcript for that meeting.", "Show me the saved recording document."',
    'reference'],
  ['recording_prepare_review',
    'Request user approval and grant access to share a selected transcript with the current conversation.\n' +
    'Use when: The user has selected a meeting transcript in this conversation and wants to approve sharing it so the assistant can review it.\n' +
    "Don't use when: You only want to open the recording or transcript for the user to view — use recording_open instead.\n" +
    'Arguments: reference is a required non-empty string (1-230 chars) identifying the selected transcript.\n' +
    'Returns: The approved transcript file descriptor (including name and revision) after documents.grant succeeds.\n' +
    'Side effects: Prompts for user approval (share_transcript) and records a conversation-scoped access grant for that exact transcript revision.\n' +
    'Fails when: Schema validation rejects missing/empty or >230-char reference; throws Error `Select a transcript within this conversation.`, `The meeting action was not approved.`, `The transcript changed after approval.`, or document port / resolveContext errors.\n' +
    'Keywords: share transcript, review meeting, approve transcript, grant transcript access\n' +
    'Example requests: "Share this meeting transcript with the chat so we can review it.", "Prepare the selected transcript for review."',
    'reference'],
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

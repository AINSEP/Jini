# Meetings

Embed the optional MCP tools using `createMeetingsMcpServer` from
`@jini-ai/agent-plugins/meetings/rpc.mjs`. Bind an authenticated recorder scope, recording window,
private storage, conversation document access, and human approval. The host handles microphone
permissions and supplies capture events to the recorder. Use `createMeetingRecorder` from
`recorder.mjs` to own one recording lifecycle per host scope.

Only the active recording window can deliver audio. Sharing a selected transcript requires
approval and a revision recheck. For notes, cite exact transcript timestamps for decisions and
proposed actions, and ask for review before creating or assigning tasks.

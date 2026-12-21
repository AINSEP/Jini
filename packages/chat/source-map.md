
`src/core/fork-from-message.ts` projects and redacts the selected transcript
prefix. `src/react/hooks/fork-from-message.ts` coordinates summary generation and
seed persistence, aborting stale requests on conversation changes. The
assistant chats client binds the hook to its existing persistence port.

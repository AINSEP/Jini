---
"@jini-ai/chat": minor
---

BREAKING: retire the unused AG-UI live-turn runner, partial JSON/form preview APIs, question-form convenience parsers and `useQuestionForms` hook, and the HTTP client's five helper methods and BYOK context types. Use `splitOnQuestionForms` for complete forms. Remove the optional `onLiveEvent` interceptor; existing hosts use `observe` or visitor delivery bindings. Palette validation and the terminal-outcome guard remain active internally. The checkpointer now uses readonly chat events directly instead of a second saved-payload type parameter.

The bare AG-UI client remains available for its CMS host consumer. Untested locally; CI pending.

---
"@jini-ai/ui": patch
---

`ExecutionTab` takes an optional `simpleKeyConnect` prop: one API key box and a Connect button on
top, with the provider rows, Base URL, Max tokens and both footers moved under a closed Advanced
section. The provider is read from the key's start and always shown (and changeable) before anything
is sent; a start that several services share, or an unknown one, asks the person to pick. Connect
lists the provider's models, tests the key with the first one, and saves it only after the test
passes, through the host's existing Save key and Save settings. A failed Connect says what went wrong
and keeps the typed key. Pass `removeKey` to offer Remove key with a confirm step. Without the prop
the tab renders as before. Also exports `recognizeKeyProvider`, `SimpleKeyConnect` and
`SimpleKeyConnectHost`.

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

A key that is saved with no model chosen reads "Key saved for X · no model chosen", not "Connected":
nothing has been tested yet. `ExecutionTab` also takes an optional `localCliFooter`, shown under the
detected agents on the Local CLI side only (not on the API key side, whichever mode is saved).

Before Connect, a saved address other than the provider's own default is named ("Sends to …"), and a
provider picked by hand that differs from the key's start says where the key will go. On narrow
screens the segmented buttons (`.jini-seg-btn`) keep their labels centred.

---
"@jini-ai/cms": patch
"@jini-ai/admin": patch
---

A provider settings save made from an out-of-date card is now refused instead of merged. The card carries a
`revision` of its saved public values; a save that sends it back gets 409 `PROVIDER_SETTINGS_CONFLICT` when
they changed, and the form keeps your entries and shows the latest values. A save without `revision` works as
before. Hosts with their own `PluginsPort` adapter need to forward `revision`; a save rule that can lock its
store can compare `expectedRevision` again inside the write. A field saved as empty now reopens empty
instead of showing its default.

---
"@jini-ai/ui": patch
---

`ByokProviderForm` accepts `showMaxTokensField={false}` for a host whose save cannot carry a token cap,
so the card no longer takes a value it would drop. Default unchanged.

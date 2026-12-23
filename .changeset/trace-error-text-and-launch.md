---
"@jini-ai/provider-plugins": patch
---

`openDefaultLocalTrace` takes `errorText`, `appVersion`, `windowsRoot` and `homeDir`, and reports the `errorText` it
applies. A launch is recorded only when `appVersion` is given. A given `errorText` wins over `capture`, so `'type'`
keeps no error message even in a `full` capture. Through the provider factories the `errorText` setting still applies
only to captures other than `full`, and `'redacted'` now also keeps AI run and turn error messages there.

---
"@jini-ai/cli": minor
"@jini-ai/cms": minor
"@jini-ai/core": patch
---

Retire unused CLI body-input, field-validation, coercion, port-validation and registry-token APIs, heuristic/boolean flag parsing, the positional double-dash mode, and unused URL fallback/timeout options. Command introspection is available through `@jini-ai/cli/introspection`.

Remove the superseded CMS forms-error subpath and single-caller projections. Use Core's delivery wire types, share the member shape, and consolidate plugin row fields while retaining endpoint allowlists, committed switch state and host subtypes. See `development/cut-log/w2-051.md` for every cut and restore path. Untested locally; CI pending.

Inline the remaining single-caller prompt-source and plugin-display helpers. Derive webhook input rows and form notification DTOs from their existing contracts; remove the unused CMS webhook status aliases.

---
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/observability": patch
---

Failure reads say why: timing groups, AI totals and job totals carry the stored error text (most
frequent first), when the last failure happened and whether the name is still failing. The page marks
failure counts with an icon, shows that detail when a failing row is opened, offers "Copy details" and,
when the host passes a target in `reporting`, "Report a problem", and the Overview lists what is failing now. An opened error offers the same two actions.

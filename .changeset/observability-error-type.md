---
'@jini-ai/core': patch
'@jini-ai/observability': patch
'@jini-ai/provider-plugins': patch
---

A reported error now reads as one type in the saved copy, the export, OpenTelemetry and Sentry: the reporter's label, else the error's own name, else its class. The new `reportedErrorType` from `@jini-ai/core/errors/group` is that rule. The OpenTelemetry and Sentry adapters also keep `incident.id` when the id's digits could pass for a card number. A subclass of a built-in error that has its own name reads as that name, also when the reporter labels it by the built-in class.

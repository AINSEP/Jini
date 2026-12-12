# Typed error text

## Action needed

- Update parsers and tests that match `(error ERR-`. A typed 5xx with a reference now reads `<own message> (CODE, error ERR-…)`. Accept the code prefix or read the structured `code` field. The placeholder suffix `(error ERR-0000-0000-0000-0000)` is gone. When no reference is available, typed copy keeps the code.
- Expect the typed error's own message in 4xx bodies. These refusals record no incident.
- Audit injected errors before deploying. Their messages must be caller-safe, with no filesystem paths, SQL, secrets or hostnames. Check `isConsentConflict`, `isThemeStylingRequired`, `isSecretStoreUnconfiguredError`, `isSelfDeleteError`, `isUserInTrashError`, `isUserDeleteUnsupportedError` and the theme, filesystem root, settings, redirect and member classifiers. Apply the same rule to injected publishing, import, migration, credential, plugin, external MCP, webhook and content errors.
- Review `CommerceUnavailableError` wording. Buyers see these messages.
- Key daemon `createRoutine*Route` copy overrides by `details.reason`. Only a matching reason selects an override.
- Update monitoring for the member sender-not-configured 503. It now records one incident. Keep the host's sender setup message safe for visitors.
- Update chat snapshots and support instructions. `pageActionFault` no longer adds “Share the error reference with support.”

## Core exports

`@jini-ai/core/errors/reporter` now exports `recordFailureOutcome` to record once and return both copy and reference, and `formatTypedIncidentCopy` to format a message with its code and an optional valid reference.

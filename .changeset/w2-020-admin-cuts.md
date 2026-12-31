---
"@jini-ai/admin": minor
---

Remove unused admin code and consolidate provider tabs, redirect locale data, plugin name formatting, and schedule-picker types.

The public surface retires `RedirectsModulePanelHook` and `SeoModulePanelHook` in favor of the shared `ModulePanelHook`, and `ExternalMcpRemoveConfirmCopy` in favor of `RemoveConfirmCopy` from the settings rules. Replace `ALWAYS_ALLOW_KEYS.list` with `ALWAYS_ALLOW_LIST_KEY`. The routines controller no longer exposes the unrendered `busyId` and `dismissNotice` outputs, and projected routine rows use `source.revision` rather than a duplicate `revision` field.

All of the CMS host's current imports remain supported. Untested locally; CI pending.

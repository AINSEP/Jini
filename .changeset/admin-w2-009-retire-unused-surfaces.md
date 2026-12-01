---
"@jini-ai/admin": minor
---

BREAKING: Retire the unused packaged React admin shell, spare SettingsPageLayout/About panel, generic rail-title hook, and redirects conformance entry. The redirect checklist remains in the test suite. Remove unused named kit facades and duplicate type aliases; retain the injected kit fields used by hosts.

Entity panel and render-argument contracts remain available through the React entity entry. Hosts using the retired shell or settings entry must compose their own frame or use the active SettingsUi screen. The existing Placeholder, appearance and theme kit contracts remain available.

---
"@jini-ai/user-management": patch
"@jini-ai/admin": patch
---

The mail page and template editor are styled again. `@jini-ai/user-management/react/mail/email.css` now covers the `email-*` classes those views render, so hosts that mount them should import it. In `@jini-ai/admin`'s `screens/email/email.css`, the flat-panel, field-width, error and disabled-button rules no longer depend on a wrapper class that was never rendered, and rules for classes the screen does not render are gone.

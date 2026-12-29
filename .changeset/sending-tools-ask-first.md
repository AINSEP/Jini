---
"@jini-ai/core": patch
"@jini-ai/user-management": patch
---

`members_request_magic_link`, `newsletter_send_test` and `newsletter_resend_confirmation` are now declared as publications and show a confirmation card before anything is sent. A declined, expired or abandoned card sends nothing, and an unattended run is refused.

Host action: `members_request_magic_link` and `newsletter_resend_confirmation` now need `approvalToolHandler` in their registration deps and the assistant surfaces passed to the builder. A host that does not supply them gets a `..._NO_CONFIRMATION_CHANNEL` refusal from those two tools and nothing is sent. `newsletter_send_test` uses the approval port the delivery tools already require.

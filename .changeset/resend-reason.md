---
"@jini-ai/cms": patch
---

The newsletter resend-confirmation route now says why it sent nothing: `{ delivered: false, reason }` with `reason` one of `not_pending`, `no_contact` or `provider_refused` (plus the provider's `refusal` code when the host reports it).

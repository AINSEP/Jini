---
"@jini-ai/daemon": minor
"@jini-ai/devops": minor
---

Tool policies now allow by default instead of refusing every call until a host opts in.

- `daemon.db.inspect`, `daemon.db.verify` and `daemon.db.vacuum` run by default and are no longer marked
  host-only (pass `exposeToModel: false` to mark them). `denyAllDaemonDbPolicy` switches them off.
- Page actions (`createFrontendCapabilityRegistrations`, `createFrontendControl`) are allowed by default.
  Capabilities that ask for confirmation or in-page approval still ask.
  `denyAllFrontendCapabilityPolicy` switches them off.
- `deploy.publish` is allowed by default and asks a person before it publishes.
  `denyAllDeployPublishPolicy` switches it off; a host that passes its own policy is unaffected.

---
"@jini-ai/admin": minor
"@jini-ai/agentic": minor
"@jini-ai/devops": minor
"@jini-ai/user-management": minor
---

Copied error details now say when the error happened.

- An assistant answer failure records `time` on its failure event and keeps it through save and reload. Older saved failures show no time.
- Sign-in (`LoginDependencies`) accepts `redactionOptions` for the host's versions and redaction rules.
- Skills, publish, owner recovery and media picker notices are stamped when the error is caught. Hosts that wrap `describeFailure` must forward the new `time` argument.
- New optional `now` clock inputs let a host or test fix the time.

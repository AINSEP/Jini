---
name: software-engineering
description: Plan, implement, debug, test and review web app changes with explicit boundaries, secure input handling and honest verification. Use for coding, bug fixes, refactors, architecture and exploratory prototypes.
---

# Software engineering

Identify the outcome, workspace and acceptance criteria. Inspect manifests, owner and callers before choosing stack guidance. Follow host permissions and repo conventions, preserve user work and keep the diff scoped.

## Route the work

Route by task area, then load the named sub-skill as needed.

{{skills_index}}

React or React Native with a shared core (logic, API, state and hooks behind injected ports) loads `orc-bash`. For UI, load the `vercel-*` skills on web or `expo-*` on mobile.

## Keep changes understandable

Keep one owner per rule. Inject effects at boundaries; keep decisions separate and orchestration thin. Use explicit inputs and return/error contracts. Avoid incidental mutation and speculative abstractions.

Validate before effects and authorize protected resources. Preserve recovery and supported behavior. State the failure, safe context and next action; redact secrets. Bound I/O, retries and waits; handle cancellation and partial failures.

Start bugs with a failing regression. Mutate added executable guards in scope. Report exact checks and limitations. Missing evidence is UNVERIFIED, never PASS.

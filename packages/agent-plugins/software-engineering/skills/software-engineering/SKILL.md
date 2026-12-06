---
name: software-engineering
description: Plan, implement, debug, test and review web app changes with explicit boundaries, secure input handling and honest verification. Use for coding, bug fixes, refactors, architecture and exploratory prototypes.
---

# Software engineering

Identify the outcome, workspace and acceptance criteria. Inspect manifests, owner and callers before choosing stack guidance. Follow host permissions and repo conventions, preserve user work and keep the diff scoped.

## Route the work

Route by task area, then load the named sub-skill as needed.

- Frontend React: web UI and shared core — `orc-bash`, `vercel-react-best-practices`, `vercel-composition-patterns`, `advanced-frontend-architecture`, `feature-slice-design`, `frontend-accessibility`
- Expo / React Native: mobile UI, data, builds — `expo-overview`, `expo-ui`, `expo-router`, `expo-native-ui`, `expo-animation`, `expo-design-system`, `expo-data-fetching`, `eas-app-stores`, `eas-update`, `vercel-react-native-skills`
- Backend and API: service boundaries and contracts — `backend-implementation`, `api-design`, `api-contracts`
- Data: schema, SQL and durable storage — `data-engineering`, `postgresql`, `sql-data-modeling`, `supabase`, `supabase-upstream`, `supabase-postgres-best-practices`
- Testing: design, scope and verification — `test-design`, `adversarial-test-design`, `e2e-test-architecture`, `focused-test`
- Security: trust boundaries and input safety — `security-review`, `secure-input-handling`, `web-compliance`
- Ops / delivery: deploy, observe and recover — `devops-delivery`, `observability-implementation`, `jini-observability-boundaries`, `infrastructure-as-code`, `incident-response`, `backup-strategy`, `disaster-recovery-planning`, `performance-engineering`
- Architecture: design and refactoring decisions — `architecture-decisions`, `design-patterns`, `testable-design-patterns`, `hexagonal-architecture`, `system-design`, `system-blueprint`, `architecture-migration`, `package-extensibility`, `improve-codebase-architecture`
- Debugging: root cause and regression — `systematic-debugging`, `refactor-patterns`, `code-inspection`, `function-quality-assessment`, `browser-live-analysis`
- UI / design: interface, themes and polish — `ui-ux-design`, `interface-design`, `theming`, `seo-geo`, `impeccable`, `shadcn-ui`, `design-taste-frontend`
- AI / LLM: retrieval, agents and context — `rag-ai-integration`, `llm-operations`, `agent-evaluation`, `context-engineering`, `tool-design`
- Workflow: scope, implement and document — `coding-foundations`, `implementation-guardrails`, `pattern-priming`, `spec-writing`, `reverse-spec`, `non-functional-requirements-discovery`, `vibe-coding`, `change-management`, `syntax-aware-editing`, `developer-documentation`, `inline-code-documentation`, `superpowers-brainstorming`, `superpowers-writing-plans`, `superpowers-verification-before-completion`
- Roles: load a focused specialist — `role-code-inspection`, `role-database`, `role-devops`, `role-docs`, `role-programmer`, `role-qa-e2e`, `role-red-team`, `role-refactor`, `role-search-visibility`, `role-security`, `role-software-architect`, `role-system-design`, `role-tdd`, `role-vibecoder`, `role-web-design`

React or React Native with a shared core (logic, API, state and hooks behind injected ports) loads `orc-bash`. For UI, load the `vercel-*` skills on web or `expo-*` on mobile.

## Keep changes understandable

Keep one owner per rule. Inject effects at boundaries; keep decisions separate and orchestration thin. Use explicit inputs and return/error contracts. Avoid incidental mutation and speculative abstractions.

Validate before effects and authorize protected resources. Preserve recovery and supported behavior. State the failure, safe context and next action; redact secrets. Bound I/O, retries and waits; handle cancellation and partial failures.

Start bugs with a failing regression. Mutate added executable guards in scope. Report exact checks and limitations. Missing evidence is UNVERIFIED, never PASS.

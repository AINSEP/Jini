---
name: software-engineering
description: Plan, implement, debug, test and review software changes with explicit boundaries and honest verification.
---

# Software engineering

Identify the outcome and acceptance criteria. Inspect the workspace, owner and callers. Follow permissions and repo conventions and keep the diff scoped.

Before writing a component, parser, script or metric, check the codebase and maintained libraries for an existing solution. Compare fit, dependencies, maintenance and licensing before choosing to reuse or build.

## Route the work

- Spec and planning: scope, reuse and constraints — `spec-writing`, `reverse-spec`, `non-functional-requirements-discovery`, `superpowers-brainstorming`, `superpowers-writing-plans`, `role-red-team`
- Architecture and API: contracts, seams and system design — `architecture-decisions`, `architecture-migration`, `backend-implementation`, `api-design`, `api-contracts`, `design-patterns`, `hexagonal-architecture`, `orc-bash`, `system-blueprint`, `system-design`, `package-extensibility`, `improve-codebase-architecture`, `role-software-architect`, `role-system-design`
- Implementation: workflows and safe changes — `coding-foundations`, `implementation-guardrails`, `pattern-priming`, `syntax-aware-editing`, `change-management`, `vibe-coding`, `role-programmer`, `role-vibecoder`, `superpowers-dispatching-parallel-agents`, `superpowers-using-git-worktrees`, `superpowers-finishing-a-development-branch`
- Verification: TDD, debugging and quality — `test-design`, `adversarial-test-design`, `e2e-test-architecture`, `focused-test`, `testable-design-patterns`, `systematic-debugging`, `performance-engineering`, `function-quality-assessment`, `role-tdd`, `role-qa-e2e`, `superpowers-verification-before-completion`
- Review and refactor: code, behavior and trust boundaries — `code-inspection`, `refactor-patterns`, `secure-input-handling`, `security-review`, `role-code-inspection`, `role-refactor`, `role-security`, `superpowers-requesting-code-inspection`, `superpowers-receiving-code-inspection`
- Docs: developer and inline documentation — `developer-documentation`, `inline-code-documentation`, `role-docs`

Keep one owner per rule. Inject effects at boundaries and separate decisions from orchestration. Validate before effects, authorize protected resources, and redact secrets. Bound I/O, retries and waits.

Start bugs with a failing regression. Mutate added executable guards. Report exactly what ran and what remains unverified.

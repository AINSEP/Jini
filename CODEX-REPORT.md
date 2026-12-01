# Jini cloud check — covjini

Checked `codex/fix-covjini-ts` at `2d19be8c945d645916801bc96440b0aafa1bdb58` on `codex/cloud-check-covjini` with Node 24.22.1, pnpm 10.33.2, and Vitest 3.2.7.

The check used a separate worktree and a frozen-lockfile install. Workspace dependencies outside the six named build targets used the Tovu Build environment's existing `dist/` outputs from its initial Jini checkout (`5ba32bed7`). Conclusions apply to the listed builds and test files with those prerequisite artifacts.

## Results by listed error

| Package and file | CI error location and subject | Status |
| --- | --- | --- |
| `admin/src/roles/__tests__/Roles.screen.unit.test.tsx` | 113 — role creation form event fixture | PASS now |
| `cms/src/admin-http/routes/system/publish-site/__tests__/trigger.test.ts` | 15 — inferred generics for the host configuration refusal | PASS now |
| `cms/src/publish/content/__tests__/raw-row-contributor.test.ts` | 331–332 — generic transaction spy and expected version for blocked apply | PASS now |
| `cms/src/publish/content/__tests__/raw-row-contributor.test.ts` | 348–349 — generic transaction spy and expected version for the missing-port cases | PASS now |
| `cms/src/trash/__tests__/directory-adapter.test.ts` | 483 and 491 — Vitest context and cleanup in the parking-error cases | PASS now |
| `daemon/src/agent-executor/__tests__/runtime-fixture.unit.test.ts` | 34 — withdrawing the live host-environment allowlist override | PASS now |
| `daemon/src/host/__tests__/fixture.unit.test.ts` | 11 — async tool handler fixture | PASS now |
| `daemon/src/http/__tests__/attachments-idle-activity.test.ts` | 79 — host reporter spy in the attachment activity cleanup test | PASS now |
| `devops/src/deploy/site/__tests__/tool-registrations.read-write.unit.test.ts` | 131 — generic export runner mock in the attribution cases | PASS now |
| `platform/src/mail/__tests__/resolve-mailer.test.ts` | 457 — HTTP request wrapper in the resolver fixture | PASS now |
| `sidecar/src/supervision/__tests__/startup-secrets.test.ts` | 69 — non-record replies injected at the IPC boundary | PASS now |

Paths in the table are relative to `packages/`. Locations refer to the CI errors before the candidate fix.

## Targeted builds

Commands ran from the checkout root after `source /workspace/.tovu-build/env.sh`.

| Command | Final result |
| --- | --- |
| `pnpm --filter @jini-ai/platform run build` | Exit 0 |
| `pnpm --filter @jini-ai/cms run build` | Exit 0 |
| `pnpm --filter @jini-ai/daemon run build` | Exit 0 |
| `pnpm --filter @jini-ai/sidecar run build` | Exit 0 |
| `pnpm --filter @jini-ai/devops run build` | Exit 0 |
| `pnpm --filter @jini-ai/admin run build` | Exit 0 |

## Targeted test commands

Commands ran from the indicated package after `source /workspace/.tovu-build/env.sh`.

| Working directory | Command | Files passed | Tests passed | Tests failed |
| --- | --- | ---: | ---: | ---: |
| `packages/admin` | `npx vitest run src/roles/__tests__/Roles.screen.unit.test.tsx` | 1 | 24 | 0 |
| `packages/cms` | `npx vitest run src/admin-http/routes/system/publish-site/__tests__/trigger.test.ts src/publish/content/__tests__/raw-row-contributor.test.ts src/trash/__tests__/directory-adapter.test.ts` | 3 | 109 | 0 |
| `packages/daemon` | `npx vitest run src/agent-executor/__tests__/runtime-fixture.unit.test.ts src/host/__tests__/fixture.unit.test.ts src/http/__tests__/attachments-idle-activity.test.ts` | 3 | 17 | 0 |
| `packages/devops` | `npx vitest run src/deploy/site/__tests__/tool-registrations.read-write.unit.test.ts` | 1 | 12 | 0 |
| `packages/platform` | `npx vitest run src/mail/__tests__/resolve-mailer.test.ts` | 1 | 52 | 0 |
| `packages/sidecar` | `npx vitest run src/supervision/__tests__/startup-secrets.test.ts` | 1 | 13 | 0 |
| **Total** | | **10** | **227** | **0** |

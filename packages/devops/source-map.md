# Deployment tool extraction provenance

## adm-deployment composition (2026-12-01)

The CMS host's `apps/admin/src/features/deployment/StaticSiteTab.tsx` composition now lives in
`src/deploy/react/StaticSiteTab.tsx` as `createStaticSiteTabProps`. It reuses this package's
`bindStaticExport`, `bindStaticPublish` and `bindPublishCredentials`; no controller logic is copied.
The CMS host's three `hooks/use-{static-export,static-publish,publish-credentials}.hooks.ts` wrappers are
deleted. Their host collaborators are injected through the CMS host's existing API dependency adapters.
The CMS host retains the tab binding, explicit host controller inputs, product copy and capability policy. Generic composition tests
live alongside the existing controller and screen suites in `y5-static-site.test.tsx`; the CMS host's suites
using its HTTP errors, credential copy, query provider and product routes remain host integration tests.

## Site-backup host binding extraction (2026-12-01)

Host sources: `apps/website/src/features/site-backup/backup-service.ts` and
`tool-registrations.ts`. Backup planning/pushing and the eight-tool catalog already live in
`src/backup/site/backup-service*.ts` and `tool-registrations.ts`; this pass reuses those implementations.
`service-bindings.ts` now composes the standard push jobs, uploads/commit, scope, size and reserved-path
helpers. `createSiteBackupModelFacingErrors` owns the injected permission/validation allowlist.
The CMS host retains only host wiring plus its dependency contract, site-aware key lookup, credential copy,
archive version/layout, trusted provider/HTTP composition and database projection policy.
Existing Jini behavior tests are retained and extended for standard-binding polling/single-use pushes
and error classification. The CMS host's real-vault/provider/archive and route integration tests stay there.

EXTRACT-S9 C4 original host source: the original host repository commit `67ae377e9200503d767aa7c3a0e65d9ea2e6ba78`, `apps/website/src/features/deployments/deploy-ops/{run-ops,secrets,typed-secret-card,tool-registrations,registry}.ts`.

The C4 seam keeps runtime in that host's `portable/ops-*.ts`, introduces consumer-only types in `src/deploy/ops-tool-contracts.ts`, and binds existing host policy. The subsequent mechanical move copies those exact runtime bodies into this package's `src/deploy/ops-*.ts`; source/provenance SHAs and the exact inventory are in the paired report. Core shapes are imported, host-specific implementations stay with the host, and source why-comments are preserved except any exact real guard rejections listed in the report.

Mechanical runtime source after the seam: the original host repository `63a620faa9dd197c689daf3d81029e3edadb16cb`, `apps/website/src/features/deployments/deploy-ops/portable/ops-{runner,secrets,secret-card,tools,registry}.ts`. These five source files are removed from the host when public bindings switch.

## w4-runtime moves (2026-11-24)

Original host source at the original host `3a93322474`: `apps/website/src/server/runtime/boot/boot-listener.ts` → `src/local-dev/index.ts` (`reserveBootListener`, `AUTO_START_PORT_ATTEMPTS`); `apps/website/src/server/runtime/boot/bind-host.ts` → `src/local-dev/bind-host.ts` (flag/env label and error factory injected). Their tests moved to `src/local-dev/__tests__/`.

## Staged runtime imports

`src/packaging/electron/typescript.ts` provides the import reader shared by the
staged closure audit and the published runtime import guard. It follows
`createRequire` bindings and saved `require.resolve` methods so deferred loads
and package lookups are checked alongside static imports.

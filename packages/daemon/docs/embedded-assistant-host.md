# Embedded assistant host

The embedded host is an app-lifetime assistant composition, not a site-sidecar supervisor or a second standalone daemon. It shares the standalone daemon's run services and exposes only tool search, tool description, and delegated tool execution over its injected loopback listener.

## Contract

- The planned `@jini-ai/daemon/host` entry accepts an app adapter, owner identity, event log, runtime ports, tool registrations, conversation store, credential crypto, connector preparation, turn policy, diagnostics, and a shutdown deadline. The host owns one run lifecycle, registry, executor pair, and listener. The app owns its HTTP adapter, native runtime, and persistence handles.
- Before listening, the host creates its work directory through the supplied port, prepares the app, and mounts only the bridge routes. It binds ephemeral IPv4 loopback and validates the returned URL. The adapter owns a partial bind if `listen` rejects. Once bound, the host releases the listener if executor construction fails.
- The app authenticates the live run bearer before parsing request bodies. The delegated route rechecks liveness and binds the decoded body to the credential's run before any target lookup or execution. That check belongs to the matched route, including equivalent dispatcher spellings. Catalog discovery is unscoped only for this single-owner host. Existing same-origin policy still applies.
- Start snapshots the turn scope before awaiting signals or policy. It finishes connector preparation before creating a run, checks admission after each preflight, subscribes the audit collector before dispatch, and forwards only app-approved attachments and executor options. System overlays stay separate from the user prompt. A provider is selected per run using the existing runtime.
- Close stops admission, revokes access, cancels live runs through the lifecycle, waits for terminal events, flushes and releases audit subscriptions, and closes the listener within the injected deadline. Failure still releases the listener and forgets scope and credentials. The app closes its runtime and database after host close. Returning from executor `run()` does not prove a provider exited.
- The JSON conversation adapter keeps the on-disk format. Summaries are newest first, messages are insertion ordered and upsert by ID, and derived titles use the first user line capped at 60 characters. Audit revisions replace the previous entry, retain up to 1,000 entries, and list 100 by default with a 1–200 limit. Mutations lock the entire read/modify/write and preserve both collections. A missing file may be created, but a failed read prevents mutation. Deleting a conversation neither cancels runs nor deletes unrelated audit rows. The app supplies the file, clock, and ID ports, owns its filename and user notices, and uses one store for transcripts and audit rows.

The desktop consumer's sites-home currently registers runner stubs. Its live site assistant is a separate, on-demand child supervisor and must remain unchanged. A later opt-in boot selection is off by default and requires sender, subscription, and attachment tests. This work does not add a renderer pane.

## Baseline and verification

The merged input revisions are `af701643088f22e33c04e46324fd4be9356ae5f7` (engine) and `d0af16d6b0d3345261b33d0ce7349a27d08e1457` (desktop consumer). No baseline command was run in the edit-only dispatch. Run these gates on the unmodified revisions first, using Node 24 and the checked-in lockfiles.

- Engine root, build with `pnpm --filter @jini-ai/server... run build`, then run `pnpm --filter @jini-ai/server exec vitest run src/__tests__/kernel-base.test.ts src/__tests__/compose-jini-kernel.test.ts src/__tests__/create-local-node-daemon.test.ts`.
- Desktop consumer root, run `npm run build --prefix packages/contracts`. Then from `apps/desktop` run `node --experimental-test-module-mocks --import ./scripts/resolve-ts-ext.ts --test src/desktop-agent.test.ts src/desktop-agent-runtime.test.ts src/desktop-agent-service.test.ts src/desktop-agent-tools.test.ts src/desktop-host-signals.test.ts src/workspace-conversation-store.test.ts src/workspace-conversation-gaps.test.ts src/desktop-chat-main.test.ts src/workspace-chat-ipc.test.ts`.

After the baseline, verify each step before advancing.

1. Run `pnpm --filter @jini-ai/daemon exec vitest run src/__tests__/run-services.test.ts`. Rebuild daemon, rerun the three server suites above, then run `pnpm --filter @jini-ai/server typecheck`.
2. Run `pnpm --filter @jini-ai/daemon exec vitest run src/__tests__/run-credentials.test.ts src/__tests__/run-credentials.characterization.test.ts src/http/__tests__/delegated-tools-run-bearer.test.ts src/http/__tests__/delegated-tools.test.ts src/http/__tests__/tool-catalog-principal.test.ts`, then daemon typecheck. Run `pnpm guard`, `pnpm check:complexity`, and `pnpm check:size` at each landing gate.

The server keeps its existing composition and feature policy. Later consumers will use the linked engine packages. Publishing and release workflows are outside this implementation.

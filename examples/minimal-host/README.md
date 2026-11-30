# examples/minimal-host

The **neutrality proof + CI gate**. It uses `@jini-ai/*` with host-owned `better-sqlite3` and `express` (plus the optional `@jini-ai/*` peers the server imports), boots
`createLocalNodeDaemon` with no product packs, and drives a real HTTP lifecycle
scenario: create, SSE stream, reconnect with a cursor, cancel, process restart,
and durable replay. It also launches a portable Node-based ACP fixture through
the real `AgentExecutor`, including the injected permission decision; no vendor
CLI or account is needed. Its host-owned drivers are deliberately tiny and
generic — no project, design, artifact, or product concepts.

The engine-boundary lint forbids this package from importing `foundry/**`, `@open-design/*`, or `next/*`. The release-set matrix boots this from **packed tarballs** (no workspace links) as a required check. If a kernel change can't be satisfied here without inventing a product concept, the change is rejected. See the extraction plan §7 + §12.

Run `pnpm canary:packed-host` from the repository root for the daemon proof.
Run `pnpm canary:packed-consumer` for the downstream UI/agent-runtime proof.
Both commands build and pack their dependency closures, then install local tarballs
in a disposable directory outside the workspace. Registry access is needed for
third-party dependencies; provider accounts and vendor CLIs are unnecessary.

The shared packer validates every export condition and wildcard against the actual
tarball, then follows literal relative imports in runtime files and declarations.
An unpacked source file cannot satisfy a missing tarball file. The downstream
canary also checks the installed UI declaration surface (`Icon` and `IconName`
are public; `ICON_RENDERERS` stays internal), checks endpoint policy through
`@jini-ai/ui/core` and the runtime root, and completes a tool-call turn through
the public runtime API with a host-owned in-memory transport. It requires the
retained provider runtime exports and DTO types in installed declarations and
rejects internal request/reduction helpers there and in the installed JavaScript.
The [provider migration guide](../../packages/agent-runtime/docs/provider-public-surface.md)
documents the 0.x surface correction.

The dependency check covers literal module specifiers. Computed imports, CSS asset
URLs, browser rendering, and full downstream application journeys need separate
checks. Any supported Open Design patch/facade proof remains separate from these
commands.

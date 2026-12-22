---
name: jini-architecture
description: How Jini is put together and where new code belongs. Use when planning a feature on Jini, choosing a package or export to reuse, adding a package or subpath, or deciding whether code belongs in the engine or in the host app.
---

# Jini architecture

Jini is a headless, agent-drivable engine published as `@jini-ai/*` packages. Hosts are separate
apps that consume them. Read the linked file for detail; this page only says which one.

## Before writing code

1. Look for it in [CAPABILITIES.md](../../../CAPABILITIES.md), then in the
   [full export index](../../../CAPABILITIES-INDEX.md).
2. Search the source. [AGENTS.md](../../../AGENTS.md) describes the code indexes and their order.
3. Reuse or extend the existing entry point instead of writing a second one.

## Where code goes

- Reusable and product-neutral: a package under `packages/`.
- Product names, product screens, product schema and migrations: the host app.
- Jini defines ports for storage, AI providers, transport and rendering. The host supplies the
  implementations or uses the standard bindings
  ([how Jini works](../../../CAPABILITIES.md#how-jini-works)).
- Platform and provider variants are optional subpath exports of their owning package, not new
  packages.

## Packages

[packages/README.md](../../../packages/README.md) covers the `jini` metadata block (domain, kind,
runtime), runtime adapters, per-subpath runtime and install isolation, optional peers and ESM-only
output. Each package's `source-map.md`, where present, says what it implements and defers.

## Hard boundaries

`pnpm guard` enforces them; the list is in
[AGENTS.md](../../../AGENTS.md#hard-boundaries-enforced-by-scriptsguardts). In short: packages
never import examples or tooling, the protocol package stays free of host types, and no product
identity appears in engine code. `examples/minimal-host` imports only `@jini-ai/*` and proves the
engine stays neutral.

## Public API changes

- A new export needs rows in both capability files.
- Do not remove or rename exports. New options are optional and keep today's behaviour when omitted.
- A user-visible change needs a `.changeset/` entry.

## References

- [Decision records](../../../docs/decisions/README.md): invariants and why they hold.
- [CI runner recipe](../../../docs/ci-runner-recipe.md)

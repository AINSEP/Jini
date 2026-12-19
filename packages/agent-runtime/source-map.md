# Codex skill isolation

When `nativeCapabilities.userSettings` is false, `src/defs/codex/home-staging.ts`
stages a fresh `CODEX_HOME` without the operator's settings or skills link.
Authentication and independently allowed MCP servers can still be present.
The file setting `features.skills = false` protects an unprobed legacy CLI.
Modern Codex tolerates that file key even when it rejects the same CLI override.

`src/detection.ts` records the existing version probe per host, definition and
resolved executable. `src/launch.ts` returns it to the daemon, which passes it
through `RuntimeBuildOptions.cliVersion` in `agent-executor/launch-configuration.ts`.
`src/defs/codex/index.ts` applies the following policy to both create and resume.
Every row also emits `-c features.plugins=false`.

| Detected Codex CLI | Additional overrides, each preceded by `-c` |
| --- | --- |
| Before 0.80.0 | `features.skills=false` |
| 0.80.0 through 0.174.x | `features.skills=false`, `skills.include_instructions=false`, `skills.bundled.enabled=false` |
| 0.175.0 and later, missing or unrecognized | `skills.include_instructions=false`, `skills.bundled.enabled=false` |

## Upstream limits

In openai/codex, `rust-v0.79.0` still has the feature in
`codex-rs/core/src/features.rs`. At `rust-v0.80.0`, `core/src/codex.rs`
loads skills unconditionally. Older permissive parsers ignore unsupported
keys, so individual controls only work where implemented. From `rust-v0.175.0`,
`utils/cli/src/{config_override,legacy_fields}.rs` rejects the old CLI key.

At `rust-v0.176.0`, `ext/skills/src/host_service.rs` excludes system skills
when bundled skills are off. `ext/skills/src/extension.rs` still resolves
explicit mentions with automatic instructions off. The CLI installs a host
provider, so `features.skip_host_skill_discovery=true` cannot bypass discovery
in `core/src/session/{session,turn_context}.rs`. There is no `skills.enabled`.
The rules in `config/src/skills_config.rs` match individual names or canonical
file paths after discovery. A wildcard cannot disable all skills.

**Residual exposure.** Codex can still discover and invoke skills from
`~/.agents/skills`, project or ancestor `.agents/skills`, project config
layers' `.codex/skills` and administrator roots (`ext/skills/src/host_roots.rs`).
Staging changes only `CODEX_HOME`. It leaves the OS home and working directory
intact. A host requiring complete isolation must also isolate those filesystem
roots. The regression tests pin argv and staged files, not upstream execution.

## External driver

This Jini test adapter is original code. The host-bound definition lives in
`src/defs/external-driver/`. The session, ticket, driver client and daemon callback
client live in `src/external-driver/`. The shell entry is `src/bin/jini-driver.ts`.
The daemon dispatches before executable resolution, after normal prompt preparation
and policy checks. The callback client uses the same scoped catalog and delegated
execution routes as the MCP server in `packages/mcp/src/bin/serve.ts`.
`packages/daemon/src/delegated-tool-bridge.ts` owns the canonical tool events
and the call to ToolExecutor. See the [driver protocol](README.md#external-driver-protocol).

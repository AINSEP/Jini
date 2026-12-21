## Live chat transports

The daemon's `liveChats` setting uses the following launch modes. Its registry keeps
one compatible CLI process per conversation and sleeps it after 15 minutes of
inactivity by default. Claude answers gated peer turns. The other live transports
record peer messages for delivery with the owner's next turn.

| Runtime | Live transport | Upstream protocol, launch flag, or per-turn reason |
| --- | --- | --- |
| aider | Per turn | [Aider scripting](https://aider.chat/docs/scripting.html) exposes a one-shot `--message` CLI and a Python API. The TUI and browser GUI have no supported headless turn wire in Jini. |
| amp | Duplex stream JSON | `amp -x --stream-json --stream-json-input`. [Amp SDK multi-turn conversations](https://www.npmjs.com/package/@ampcode/sdk#multi-turn-conversations) |
| amr | ACP | `amr agent run --runtime opencode`. [Jini ACP runtime guide](../../docs/new-agent-runtime-acp.md) |
| antigravity | ACP | `acp --process-per-session`. [Antigravity ACP registry manifest](https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json) |
| auggie | ACP | `auggie --acp`. [Auggie ACP](https://docs.augmentcode.com/cli/acp) |
| claude | Claude stream JSON | `--input-format stream-json --output-format stream-json --replay-user-messages`, SDK controls and owner-only tools. [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference) |
| cline | ACP | `cline --acp`. [Cline CLI](https://github.com/cline/cline) |
| codebuddy | Duplex stream JSON | `codebuddy -p --input-format stream-json --output-format stream-json --verbose`. [Codebuddy CLI package](https://www.npmjs.com/package/@tencent-ai/codebuddy-code) |
| codex | Parallel app-server change | `codex app-server`. [Codex app-server](https://developers.openai.com/codex/app-server/) |
| crush | Per turn | `crush run`. [Crush server](https://github.com/charmbracelet/crush/blob/main/docs/server/api/index.md) uses its own HTTP protocol, which needs a separate transport. |
| cursor-agent | ACP | `cursor-agent acp`. [Cursor ACP registry manifest](https://github.com/agentclientprotocol/registry/blob/main/cursor/agent.json) |
| deepseek | ACP | `codewhale serve --acp` on the CodeWhale dispatcher. [CodeWhale ACP](https://github.com/codewhale-hq/Codewhale/blob/main/docs/ACP.md) |
| devin | ACP | `devin acp`. [Devin CLI](https://docs.devin.ai/work-with-devin/devin-cli) |
| droid | ACP | `droid exec --output-format acp-daemon`. [Factory Droid ACP registry manifest](https://github.com/agentclientprotocol/registry/blob/main/factory-droid/agent.json) |
| external-driver | Per turn | The [external driver port](src/defs/external-driver/index.ts) issues separate HTTP turns and supplies no CLI process. |
| gemini | Retired definition | Gemini CLI supports ACP, but Jini removed its registry entry. Antigravity is the current Google CLI definition. |
| goose | ACP | `goose acp`. [Goose CLI commands](https://block.github.io/goose/docs/guides/goose-cli-commands/) |
| grok-build | ACP | `grok agent --no-leader stdio`. [Grok Build agent mode](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md) |
| hermes | ACP | `hermes acp --accept-hooks`. [Hermes Agent](https://github.com/NousResearch/hermes-agent) |
| kilo | ACP | `kilo acp`. [Kilo CLI](https://github.com/Kilo-Org/kilocode) |
| kimi | ACP | `kimi acp`. [Kimi CLI](https://github.com/MoonshotAI/kimi-cli) |
| kiro | ACP | `kiro-cli acp`. [Kiro CLI](https://kiro.dev/docs/cli/) |
| mimo | ACP | `mimo acp`. [MiMo Code ACP command](https://github.com/XiaomiMiMo/MiMo-Code/blob/main/packages/cli/src/cli/cmd/acp.ts) |
| opencode | ACP | `opencode acp`. [OpenCode ACP](https://opencode.ai/docs/acp/) |
| opencode-acp | ACP | `opencode acp`. [Exported definition](src/defs/opencode-acp/index.ts), outside the picker registry. |
| pi | Pi RPC | `pi --mode rpc`. [Pi RPC protocol](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md) |
| qoder | ACP | `qodercli --acp`. [Qoder integration guide](https://github.com/QoderAI/qoder-acp-demos/blob/main/typescript/docs/integration-guide.md) |
| qwen | ACP | `qwen --acp`. [Qwen Code ACP configuration](https://github.com/QwenLM/qwen-code/blob/main/docs/users/integration-zed.md#manual-configuration) |
| reasonix | ACP | `reasonix acp`. [Definition and up-to-date launch flags](src/defs/reasonix/index.ts) |
| trae-cli | ACP | `traecli acp serve`. [Definition and permission-specific flags](src/defs/trae-cli/index.ts) |
| vibe | ACP | `vibe-acp`. [Mistral Vibe](https://github.com/mistralai/mistral-vibe) |

The launch policy falls back to a new process for run-scoped tool configurations
that cannot be replaced on the live wire. This includes ACP's static MCP bridge
configuration and Codebuddy's staged MCP file. For runtimes without a bound
adapter, the daemon logs `LIVE_CHAT_UNSUPPORTED:<runtime>` once per executor.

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

## Launch adapter provenance

The daemon now reads runtime config keys and delivery details through the bound
launch strategies. These notes record the vendor-specific behavior that led to
those slots. References to old symbols, rollout phases, and defaults describe
the original extraction, including the config isolation rollout before it
became opt-in.

### Child cleanup

Removes every temp file `run()` staged for this run — a `promptViaFile`
def's prompt file (grok-build) and a `needsAgentLogFile` def's log file
(antigravity) — after the child exits. Deliberately one composed closure
rather than one field per file: the two are staged at the same point and
must be released on the same set of paths, and a second parallel field
is exactly how one of them ends up forgotten on a path the other covers.
A no-op default when neither was staged — see `run()`'s
`preparePromptFileForAgent`/`prepareAgentLogFile` call sites.

### Environment merge order

Phase 6a/10c: the subprocess environment every env-riding mechanism uses — mechanism 3+4
(`'opencode-env-content'`/`'mimo-env-content'`, merged into whatever the host already set there,
never a CLI argument: the config embeds `JINI_DAEMON_TOKEN`, and process arguments are readable
by any other local user through `ps`), mechanism 5 (`'codex-toml'`, `CODEX_HOME` relocation),
mechanism 6 (`'env-passthrough'`, the bridge entry's flat env vars set directly with no carrier
document — see {@link McpBridgeDelivery}'s own doc), a
`systemPromptDelivery: 'env-var'` def's overlay (`reasonix`'s `REASONIX_ACP_SYSTEM_APPEND` today
— see `resolveSystemPromptOverlayDelivery`'s own doc), and a `'config-instructions-file'` def's
staged overlay file (`opencode` today — see `mergeEnvContentInstructions`'s own doc (agent-runtime opencode def)). Pure
— `stagedHome` and `stagedInstructionsFile` arrive already staged by
{@link prepareRunHomeIfNeeded} and {@link prepareSystemPromptOverlayFileIfNeeded} respectively,
the only parts of this mechanism that are NOT pure (real `mkdtemp`/`writeFile` calls).
@param spawnEnv - The env every other spawn-time step (launch-path resolution, `applyAgentLaunchEnv`) already computed.
@param mcpBridge - This run's resolved bridge delivery, or `null` for an unconfigured host / no-strategy def.
@param stagedHome - The staged scratch home path for a `'codex-toml'` def with the runtime's `withStagedHome` that points the child at it, or `undefined` for every other run (including a `'codex-toml'` def when `mcpJsonInjection` was never configured — see `prepareRunHomeIfNeeded`'s own gate).
@param systemPromptEnvOverrides - `resolveSystemPromptOverlayDelivery`'s `envOverrides` — `{}` (default) for every def but an `'env-var'`-strategy one with an overlay present, in which case it carries that one var. Applied after `stagedHome`, so it can never be shadowed by it — the two never share a key (`CODEX_HOME` vs. e.g. `REASONIX_ACP_SYSTEM_APPEND`), so the ordering is a documentation choice, not a correctness one.
@param stagedInstructionsFile - `varName` (from the def's own `systemPromptDelivery` declaration) and the staged overlay file's `path`, or `undefined` for every def but a `'config-instructions-file'` one with an overlay present. Merged into `varName`'s value AFTER the `mcp` merge above (reading `envContentApplied`, not the original `spawnEnv`, for that same key) so both a `mcp` entry and an `instructions` entry from the two mechanisms survive together in one document — confirmed live this coexistence is safe (see `mergeEnvContentInstructions`'s doc (agent-runtime opencode def)).
@complexity O(1) plus `mergeEnvContentMcpConfig`'s and `mergeEnvContentInstructions`'s own `JSON.parse`/`JSON.stringify` cost.
@overallScore 100/100

`'env-passthrough'` (antigravity): no document, no named carrier variable — the bridge
entry's own `env` keys (`JINI_RUN_ID`/`JINI_DAEMON_URL`/`JINI_DAEMON_TOKEN`) are set directly
on the child's environment, for the spawned CLI to inherit down to its own globally
pre-registered MCP child in turn. See `McpBridgeDelivery`'s own doc for why this def has no
config document to merge into at all.

Finding 1 of SEC-assistant-env-isolation-2026-09-07: same "only set when staged" shape as
codexHomeApplied above — mutually exclusive with it in practice (stagedHome is only ever set
for a 'codex-toml' bridge, claudeConfigDir only ever for a `claude`-id run), so both existing
side by side here is a documentation convenience, not a real collision risk.

### Build arguments and system instructions

Matches claude.ts buildArgs' own `typeof x === 'string' && x` truthiness check, so an empty
string or explicit `null` (no resume target yet) is treated as absent here too, rather than
manufacturing a context that carries a session field the def would ignore anyway.

Phase 10b1: `systemPromptDelivery: { strategy: 'config-instructions-file' }`'s one effect —
stages the computed overlay to a fresh, run-scoped temp file, so `computeChildEnv` has a real
path to merge into that def's `instructions` config array (see
`mergeEnvContentInstructions`'s own doc (agent-runtime opencode def) for the live verification this mechanism rests on).
`null` for every other strategy, an unset `systemPromptDelivery`, or no overlay present at all —
byte-identical to before this mechanism existed, matching {@link writeMcpJsonIfNeeded}'s and
{@link prepareRunHomeIfNeeded}'s identical no-op-when-inapplicable gate.

`opencode`'s `instructions` field only accepts a file path or a remote URL — confirmed live
(2026-09-01): a literal instruction string in the array is silently ignored (no error, just never
honored), so an inline-text shortcut is not available and this staging step is load-bearing, not
a defensive extra.
@param input.def - Only used for its `id`, in the failure message, and its `systemPromptDelivery` declaration.
@param input.overlay - The computed `PromptAugmenter.systemOverlay()` result for this run.
@param deps.mkdtemp - Creates the run-scoped directory from a prefix; default a fresh `mkdtemp` under `os.tmpdir()`.
@complexity O(1) plus one directory creation and one file write.
@overallScore 100/100

### MCP and config isolation staging

Supply the HTTP endpoint to this CLI's run-scoped home staging. `codex` receives the HTTP MCP endpoint through its staged home; every other def gets nothing extra.
A def with a staged home receives the HTTP MCP endpoint through it, so the runtime's `mcpHome` slot is the gate.

Finding 1 of SEC-assistant-env-isolation-2026-09-07's one effect — stage this run's scratch
`CLAUDE_CONFIG_DIR` directory. Unconditional for a `claude`-id run (unlike CODEX_HOME above,
this does not depend on `mcpJsonInjection` being configured at all — see
`prepareClaudeConfigDirIfNeeded`'s own doc for why). Placed here only to stay adjacent to the
other pre-`computeChildEnv` staging steps; `claude.ts`'s `buildArgs` needs no argv change for
this (CLAUDE_CONFIG_DIR is an env var, not a flag), same as CODEX_HOME.

Mechanism 1 of 5's one effect — stage this run's own MCP config file (run-scoped, see
`buildClaudeMcpDelivery`) before spawn so the `--mcp-config <path>` argv buildArgs just produced
points at a real file. Skipped entirely for the other four mechanisms and whenever no bridge
was resolved at all. `writtenMcpJsonPath` is set only once the write actually happens, so
`cleanupStagedFiles` knows there is a live-token file to remove afterward.
If personal MCP already supplied the argv path, skip the project-local write entirely.

Mechanism 5 of 5's one effect — stage this run's scratch `CODEX_HOME` directory. Skipped
entirely for the other four mechanisms and whenever no bridge was resolved at all.
`codex.ts`'s `buildArgs` needs no argv change for this (CODEX_HOME is an env var, not a flag),
so — unlike the `.mcp.json` staging above — this can run after `buildArgs` with no ordering
constraint of its own; it is placed here only to keep the two staging steps adjacent.
App-owned state also needs a home without a bridge. Staging reads the host env even in CLI
parity, since the filtered spawn env can omit the native login location.

Computed only now, not right after `mcpBridge` resolution: mechanism 5's directory path is
not known until the staging step directly above actually runs `mkdtemp` (see
`McpBridgeDelivery`'s `'codex-toml'` variant doc for why it cannot be pre-computed the way
`'claude-mcp-json'`'s deterministic path is). Nothing between the old, earlier call site and
here ever read `childEnv`, so moving the call cost nothing.

- Legacy daemon option rationale: Reply length for a native Claude or Codex run with an explicit systemPromptOverlay. Defaults to Short.

## CLI isolation

`src/cli-isolation.ts` binds runtime-specific launch configuration through `runtime-strategies.ts`.
The daemon consumes the same binding before dispatching a one-shot or live-chat run. Codex
reuses the staged home and app-owned session-store binding. Native CLI tool frames enter the
existing stream-event channel through `defs/codex/event-stream.ts` and
`defs/cursor-agent/event-stream.ts`.

### Codex live chats

`defs/codex/live-chat-session.ts` owns the stdio app-server handshake, thread
resume, owner-turn dispatch and interruption. `live-stream.ts` translates
notifications for the existing Codex event parser. The daemon owns the
conversation, idle timer configuration and peer mailbox. Codex peer mail is
record-only because app-server can run some tools without requesting approval.
Staged homes belong to the live process, and the daemon's next staged
configuration is reloaded before its owner prompt. An unavailable app-server
handshake falls back to the original exec invocation before sending a prompt.

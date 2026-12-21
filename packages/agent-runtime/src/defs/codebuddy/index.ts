import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { addDirArgs, permissionModeArgs, resolveCapabilities, sessionArgs } from '../claude-compatible-args.js';
import { buildClaudeMcpConfigArgs, DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { PICKER_REASONING_LEVEL_IDS, PICKER_REASONING_OPTIONS } from '../../core/model-discovery-shared.js';

const CODEBUDDY_DEFAULT_EFFORT = 'medium';

/** A picker level passes through; no level, or a legacy one such as `default`, names the default. */
function codebuddyEffort(reasoning: string | null | undefined): string {
  return reasoning && PICKER_REASONING_LEVEL_IDS.includes(reasoning) ? reasoning : CODEBUDDY_DEFAULT_EFFORT;
}

// Codebuddy Code (https://www.codebuddy.cn) — a Claude Code–compatible CLI
// that ships as `codebuddy` (short alias: `cbc`). The argument surface is a
// superset of Claude Code's `-p` mode: `--output-format stream-json`,
// `--input-format stream-json`, `--permission-mode`, `--session-id`,
// `--resume`, `--add-dir`, `--include-partial-messages`, and `--model` all
// work identically. The stream wire format matches Claude Code's, so we reuse
// `streamFormat: 'claude-stream-json'`.
//
// Key differences from the claude adapter:
//   • Binary names: `codebuddy` / `cbc` (not `claude` / `openclaude`).
//   • `--effort` flag for reasoning control (minimal/low/medium/high/xhigh/max).
//   • Richer multi-provider model list (GLM, Kimi, MiniMax, Claude, GPT,
//     Gemini, DeepSeek) exposed through `--model <id>`.
//   • `--mcp-config <fileOrString>` for MCP server injection (the daemon can
//     also write `.mcp.json` to the project cwd, same as Claude Code).

const CODEBUDDY_FALLBACK_MODELS = [
  DEFAULT_MODEL_OPTION,
  // GLM family (Zhipu AI)
  { id: 'glm-5.1-ioa', label: 'glm-5.1-ioa' },
  { id: 'glm-5v-turbo-ioa', label: 'glm-5v-turbo-ioa' },
  // Claude family (via Codebuddy proxy)
  { id: 'claude-opus-4.8-1m', label: 'claude-opus-4.8-1m' },
  { id: 'claude-opus-4.8', label: 'claude-opus-4.8' },
  { id: 'claude-sonnet-4.6-1m', label: 'claude-sonnet-4.6-1m' },
  { id: 'claude-haiku-4.5', label: 'claude-haiku-4.5' },
  // GPT family
  { id: 'gpt-5.5', label: 'gpt-5.5' },
  { id: 'gpt-5.4', label: 'gpt-5.4' },
  { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
  // Gemini family
  { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash' },
  // DeepSeek family
  { id: 'deepseek-v4-pro-ioa', label: 'deepseek-v4-pro-ioa' },
  { id: 'deepseek-v4-flash-ioa', label: 'deepseek-v4-flash-ioa' },
  // Kimi family
  { id: 'kimi-k2.6-ioa', label: 'kimi-k2.6-ioa' },
  // MiniMax family
  { id: 'minimax-m3-ioa', label: 'minimax-m3-ioa' },
  { id: 'minimax-m2.7-ioa', label: 'minimax-m2.7-ioa' },
];

export const codebuddyAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('codebuddy', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => codebuddyAgentDef.fallbackModels }),
    id: 'codebuddy',
    name: 'Codebuddy Code',
    bin: 'codebuddy',
    // `cbc` is the short alias shipped alongside `codebuddy`. Tried as a
    // fallback when the primary binary isn't on PATH.
    fallbackBins: ['cbc'],
    versionArgs: ['--version'],
    helpArgs: ['-p', '--help'],
    capabilityFlags: {
      // Same probing strategy as the claude adapter: these flags live under
      // the `-p` subcommand help, so we probe `codebuddy -p --help`.
      '--include-partial-messages': 'partialMessages',
      '--add-dir': 'addDir',
    },
    fallbackModels: CODEBUDDY_FALLBACK_MODELS,
    // Codebuddy CLI does not ship a `models` subcommand; the supported model
    // ids are advertised in `--help` output. Fallback list above covers the
    // current set; users can type custom ids through the "Custom" input.
    // Codebuddy CLI --effort supports exactly 6 levels:
    //   minimal, low, medium, high, xhigh, max
    // We used to additionally expose a synthetic `default` sentinel as the FIRST
    // option so the web pickers (AvatarMenu / SettingsDialog) — which
    // fall back to `reasoningOptions[0].id` when nothing is saved yet —
    // surface a real "use Codebuddy's own default" choice that round-trips
    // to "no --effort flag".
    // The pickers offer low through xhigh only (owner rule 2026-12-14). The old
    // synthetic `default` entry is gone: the web pickers now preselect
    // `defaultReasoning` below, and `buildArgs` always names a level, so the
    // picker never shows "Default" while the run gets some unnamed level.
    reasoningOptions: [...PICKER_REASONING_OPTIONS],
    // Codebuddy's CLI reference (codebuddy.ai/docs/cli/cli-reference) documents
    // no session default; `medium` matches Claude Code, whose flags it mirrors.
    // UNVERIFIED against a running Codebuddy build.
    defaultReasoning: CODEBUDDY_DEFAULT_EFFORT,
    buildArgs: (_requiredArgs, { extraAllowedDirs = [], options = {}, runtimeContext = {} } = {}) => {
      const caps = resolveCapabilities({ agentId: 'codebuddy', options });
      return [
        // Same stdin strategy as Claude Code: `--input-format stream-json`
        // enables JSONL stdin so the daemon can answer AskUserQuestion tool
        // calls. `--output-format stream-json` gives us SSE-style events.
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        // `--include-partial-messages` lands richer streaming deltas. Gate on
        // the help-text probe to avoid "unknown option" errors on older builds.
        ...(caps.partialMessages ? ['--include-partial-messages'] : []),
        ...nonDefaultFlag({ flag: '--model', value: options.model }),
        // Reasoning effort control — Codebuddy supports `--effort <level>`.
        // The `default` sentinel means "let Codebuddy pick" — omit the flag.
        // That was the old behaviour: now no level, or a legacy one such as
        // `default`, names `defaultReasoning` explicitly.
        '--effort', codebuddyEffort(options.reasoning),
        ...addDirArgs({ extraAllowedDirs, caps }),
        // Session continuity: Codebuddy supports `--resume <id>` and
        // `--session-id <uuid>` identically to Claude Code.
        ...sessionArgs({ runtimeContext }),
        ...permissionModeArgs({ options }),
        // Same explicit staged-config delivery as the claude def, through the same shared helper —
        // see `buildClaudeMcpConfigArgs`'s doc. Without this, declaring
        // `externalMcpInjection: 'claude-mcp-json'` (below) only got the file *written*; Codebuddy
        // then had to auto-discover it, which is exactly the headless-trust-prompt hang the claude
        // fix was built to avoid. Both flags are documented on Codebuddy's own CLI reference
        // (`--mcp-config <fileOrString>`, `--strict-mcp-config`), so the strict-isolation guarantee
        // is not silently degraded here relative to claude.
        ...buildClaudeMcpConfigArgs({ runtimeContext }, options),
      ];
    },
    promptViaStdin: true,
    promptInputFormat: 'stream-json',
    streamFormat: 'claude-stream-json',
    liveChat: { transport: 'stdio-stream-json', peerTurns: 'record-only' },
    // Codebuddy CLI auto-loads `.mcp.json` from the project cwd at spawn
    // (same behavior as Claude Code), so the daemon can write the user's
    // external MCP servers there before launching.
    externalMcpInjection: 'claude-mcp-json',
    resumesSessionViaCli: true,
    installUrl: 'https://www.codebuddy.cn',
    docsUrl: 'https://www.codebuddy.cn/docs/workbuddy/Overview',
} satisfies RuntimeAgentDef;

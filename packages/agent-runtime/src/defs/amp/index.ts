import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

// Amp CLI (https://ampcode.com) is a full agentic coding CLI, argv-shaped
// much like Claude Code: it has a headless execute mode and emits a
// "Claude Code-compatible stream JSON format", which lets us reuse the
// existing `claude-stream-json` parser verbatim instead of writing a new one.
//
// Transport:
//   - `-x` / `--execute` runs headless: the agent executes the prompt and
//     prints only its final assistant message (we read the structured
//     stream instead). The prompt is delivered via stdin (`promptViaStdin`),
//     matching the `echo "..." | amp -x` shape documented in `amp --help`.
//     This avoids the argv length caps that bite Claude on a single
//     `-p <body>` argv entry.
//   - `--stream-json` (requires `--execute`) switches stdout to the
//     Claude-Code-compatible JSONL stream the daemon already parses.
//   - `--dangerously-allow-all` is the non-interactive auto-approve flag
//     (Amp's equivalent of Codex's headless
//     auto-approve): without it the agent blocks waiting for human approval
//     on every tool call.
//
// Prompt stays plain-text on stdin (default `promptInputFormat`), so the
// daemon writes the composed prompt and closes stdin — a clean one-shot
// turn. We deliberately do NOT use `--stream-json-input`; that path is for
// streaming further JSONL user messages mid-turn (Claude's AskUserQuestion
// tool_result loop), which Amp does not need for the render flow.
//
// Models: Amp has no `--model` flag — it selects the model through its agent
// `--mode` (deep / smart / rush). We surface those modes through the model
// picker and map the chosen id onto `--mode`, and disable the free-text
// "Custom model" input since an arbitrary model id is meaningless here.
const AMP_MODE_OPTIONS = [
  { id: 'smart', label: 'Smart (mode)' },
  { id: 'deep', label: 'Deep (mode)' },
  { id: 'rush', label: 'Rush (mode)' },
];
const AMP_MODES: ReadonlySet<string> = new Set(AMP_MODE_OPTIONS.map(option => option.id));

export const ampAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('amp', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => ampAgentDef.fallbackModels }),
  id: 'amp',
  name: 'Amp',
  bin: 'amp',
  versionArgs: ['--version'],
  // The "model" picker actually selects Amp's agent mode.
  fallbackModels: [DEFAULT_MODEL_OPTION, ...AMP_MODE_OPTIONS],
  supportsCustomModel: false,
  // Plugin-agent model IDs cannot pin the built-in agent's smart/deep/rush routing.
  supportsConcreteModelSelection: false,
  buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extraAllowedDirs = [], options = {} } = {}) => {
    // See `RuntimeBuildOptions.permissionMode`'s doc: bypass is the default (unchanged
    // behavior) unless a caller explicitly opts into a restricted run, in which case Amp
    // blocks on tool calls that would need approval rather than auto-running them.
    const args = ['-x', '--stream-json'];
    if (options.permissionMode !== 'restricted') {
      args.push('--dangerously-allow-all');
    }
    if (options.model && options.model !== 'default' && AMP_MODES.has(options.model)) {
      args.push('--mode', options.model);
    }
    return args;
  },
  promptViaStdin: true,
  streamFormat: 'claude-stream-json',
  liveChat: { transport: 'stdio-stream-json', peerTurns: 'record-only', streamInputFlag: '--stream-json-input' },
  // No `externalMcpInjection` yet, though Amp does have real native MCP support:
  // `.amp/settings.json`'s `amp.mcpServers` key (workspace- or global-scoped),
  // plus an `amp mcp add [--workspace]` CLI mutator. It doesn't fit any of the
  // four wired strategies — the file/schema differ from `.mcp.json`
  // (`'claude-mcp-json'`), Amp isn't ACP, and it isn't an env-var-content format
  // (`'opencode-env-content'`/`'mimo-env-content'`). Workspace MCP servers also
  // "require explicit approval before they can run" with no confirmed
  // non-interactive bypass, so a new strategy here would still need that
  // verified against a live headless `amp -x` run before it's safe to wire.
} satisfies RuntimeAgentDef;

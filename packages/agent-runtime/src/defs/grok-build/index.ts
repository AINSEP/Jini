import { createAgentModelDiscovery } from '../../model-discovery-native.js';

import { DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type { RuntimeModelOption, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { PICKER_REASONING_LEVEL_IDS, PICKER_REASONING_OPTIONS } from '../../core/model-discovery-shared.js';

const GROK_DEFAULT_EFFORT = 'high';

/** Agent id, binary name and the routing-mode default model id. */
const GROK_BUILD_ID = 'grok-build';

const GROK_MODEL_ID_RE = /^(?:[*•-]\s*|(?=grok-))([a-z0-9][a-z0-9./_:@\[\]-]*)(?:\s+\(default\))?\s*$/i;

export function parseGrokBuildModels({ stdout }: { stdout: string }): RuntimeModelOption[] {
  const seen = new Set<string>();
  const out: RuntimeModelOption[] = [DEFAULT_MODEL_OPTION];
  for (const rawLine of String(stdout || '').split('\n')) {
    const match = rawLine.trim().match(GROK_MODEL_ID_RE);
    const id = match?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: id, identityKind: /^(?:xai\/)?grok-/i.test(id) && id !== GROK_BUILD_ID ? 'concrete' : 'routing-mode' });
  }
  return out;
}

function grokModelSupportsReasoningEffort(model: string | null | undefined): boolean {
  if (!model || model === DEFAULT_MODEL_OPTION.id || model === GROK_BUILD_ID) return false;
  return /reasoning/i.test(model);
}

// xAI's first-party CLI agent — https://x.ai/cli — distributed as the
// `grok` binary. Installed via `curl -fsSL https://x.ai/cli/install.sh | bash`,
// which symlinks `~/.grok/bin/grok` into PATH.
//
// `grok` ships its own SuperGrok OAuth dance (the same `auth.x.ai` issuer +
// loopback-redirect shape a host's own xAI settings panel might use), so
// it's already authenticated by the time detection finds the binary; the
// host does not need to inject credentials. Users authenticate once with
// `grok login --oauth` and the resulting `~/.grok/auth.json` is what every
// spawned invocation reads.
//
// Headless mode uses `--prompt-file <PATH>` because recent Grok CLI builds
// require `-p/--single` to receive the prompt as an argv value and no longer
// read piped stdin. A host's composed prompts can exceed safe argv limits,
// so the caller stages the prompt in a temp file and passes that path here.
// The CLI also exposes `--output-format streaming-json`, but the
// streaming-json schema is xAI-specific and there is not yet a parser for
// it here. To ship the runtime now and let a chat UI at least talk to grok,
// this defaults to `plain` streamFormat (single-turn text reply, no
// tool_use streaming). Upgrading to a `grok-stream-json` event parser is
// follow-up work once the format is stable enough to lock in.
export const grokBuildAgentDef = {
  // `grok models` prints status/header lines plus bullet-prefixed model ids.
  // Parse only bullet rows or bare grok IDs so UI pickers don't show prose such as
  // "You are logged in with grok.com" as selectable model names.
  ...createAgentModelDiscovery(GROK_BUILD_ID, { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => grokBuildAgentDef.fallbackModels, args: ['models'], parse: parseGrokBuildModels }),
  id: GROK_BUILD_ID,
  name: 'Grok Build',
  bin: 'grok',
  versionArgs: ['--version'],
  helpArgs: ['-p', '--help'],
  fallbackModels: [
    DEFAULT_MODEL_OPTION,
    { id: GROK_BUILD_ID, label: 'grok-build (xAI · default)' },
    { id: 'grok-4.3', label: 'grok-4.3 (xAI)' },
    { id: 'grok-4.20-reasoning', label: 'grok-4.20-reasoning (xAI · deep)' },
    {
      id: 'grok-4.20-non-reasoning',
      label: 'grok-4.20-non-reasoning (xAI · fast)',
    },
    {
      id: 'grok-4.20-multi-agent',
      label: 'grok-4.20-multi-agent (xAI · orchestration)',
    },
  ],
  // Grok Build CLI v0.1.212+ enforces `-p, --single <PROMPT>` as
  // value-required, while a host's composed prompts can exceed safe argv
  // budgets. Use the CLI's explicit prompt-file transport instead.
  buildArgs: ({}, { options = {}, runtimeContext = {} } = {}) => {
    if (!runtimeContext.promptFilePath) {
      throw new Error('grok-build requires runtimeContext.promptFilePath');
    }
    const args = ['--prompt-file', runtimeContext.promptFilePath];
    if (options.model && options.model !== DEFAULT_MODEL_OPTION.id) {
      args.push('--model', options.model);
    }
    // Only reasoning models take an effort. No level, or a legacy one such as `max`, names
    // `defaultReasoning`, so the run gets the level the picker showed.
    if (grokModelSupportsReasoningEffort(options.model)) {
      const effort = options.reasoning && PICKER_REASONING_LEVEL_IDS.includes(options.reasoning)
        ? options.reasoning
        : GROK_DEFAULT_EFFORT;
      args.push('--effort', effort);
    }
    return args;
  },
  // Low through xhigh only (owner rule 2026-12-14); `max` is no longer offered.
  reasoningOptions: [...PICKER_REASONING_OPTIONS],
  // xAI's API docs give `reasoning_effort` a default of "high" for current reasoning models.
  // UNVERIFIED against the grok CLI itself, which is not installed here.
  defaultReasoning: GROK_DEFAULT_EFFORT,
  promptViaFile: true,
  promptViaStdin: false,
  streamFormat: 'plain',
  liveChat: { transport: 'acp', peerTurns: 'record-only', acpArgs: argv => {
    const model = argv.indexOf('--model');
    // A live chat owns its process and must not attach to a shared leader.
    return ['agent', '--no-leader', ...nonDefaultFlag({ flag: '--model', value: model < 0 ? undefined : argv[model + 1] }), 'stdio'];
  } },
  installUrl: 'https://x.ai/cli',
  docsUrl: 'https://x.ai/cli',
  // No `externalMcpInjection`: Grok Build does ship native MCP support and
  // reads `.mcp.json`/Claude/Cursor configs directly ("zero configuration
  // needed" per xAI's docs) plus `grok mcp enable/disable <name>` CLI
  // control, but that is auto-discovery of a fixed path, not an explicit
  // `--mcp-config <path>` flag. `buildArgs` above already had to route around
  // several non-standard CLI quirks for this def (`--prompt-file` instead of
  // stdin/argv); auto-discovery risks the same interactive-trust-prompt stall
  // `'claude-mcp-json'` was built to avoid for Claude Code (see
  // `buildClaudeMcpConfigArgs`'s doc), unverified here. Needs live
  // verification before any strategy — new or reused — is safe to assign.
} satisfies RuntimeAgentDef;

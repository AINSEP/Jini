import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const qwenAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('qwen', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => qwenAgentDef.fallbackModels }),
    id: 'qwen',
    name: 'Qwen Code',
    bin: 'qwen',
    versionArgs: ['--version'],
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      { id: 'qwen3-coder-plus', label: 'qwen3-coder-plus' },
      { id: 'qwen3-coder-flash', label: 'qwen3-coder-flash' },
    ],
    // Prompt delivered via stdin (gated by `promptViaStdin: true`) to avoid Windows
    // `spawn ENAMETOOLONG` for large composed prompts. Qwen Code is a
    // Gemini-CLI fork and supports the same `--yolo` non-interactive mode.
    // Qwen Code reads from piped stdin when no positional prompt is supplied.
    // Current Qwen treats/rejects a bare `-` rather than needing it as a stdin sentinel.
    buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options = {} } = {}) => {
      // See `RuntimeBuildOptions.permissionMode`'s doc: bypass is the default (unchanged
      // behavior) unless a caller explicitly opts into a restricted run.
      return [
        ...(options.permissionMode !== 'restricted' ? ['--yolo'] : []),
        ...nonDefaultFlag({ flag: '--model', value: options.model }),
      ];
    },
    promptViaStdin: true,
    streamFormat: 'plain',
    liveChat: { transport: 'acp', peerTurns: 'record-only', acpArgs: argv => ['--acp', ...argv] },
    // No `externalMcpInjection`: Qwen Code (a Gemini CLI fork) does support
    // native MCP via `mcpServers` in `.qwen/settings.json` (project) /
    // `~/.qwen/settings.json` (user) — one key alongside unrelated settings,
    // not a dedicated file — with no confirmed CLI flag to point elsewhere or
    // force-trust project servers in headless mode. Structurally closest to
    // the `'opencode-env-content'`/`'mimo-env-content'` merge-into-an-
    // existing-document pattern, but delivered via a settings *file* at a
    // fixed relative path rather than an env var, so it doesn't literally fit
    // either. Needs a new settings.json-merge strategy.
} satisfies RuntimeAgentDef;

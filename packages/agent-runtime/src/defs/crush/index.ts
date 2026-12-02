import { createAgentModelDiscovery } from '../../model-discovery-native.js';
/**
 * @module defs/crush
 *
 * Charm's Crush (`crush`). Checked against upstream source (`internal/cmd/run.go` / `root.go`):
 * `crush run [prompt...]` runs one prompt non-interactively and exits; with no prompt args, piped
 * stdin becomes the whole prompt ("no prompt provided" only when both are empty). The answer is
 * plain text on stdout, the spinner goes to stderr and `--quiet` hides it. `--yolo` (root flag)
 * skips permission requests; `--model` takes `model` or `provider/model`.
 *
 * No `externalMcpInjection`: Crush reads MCP servers from its `crush.json` config, with no
 * per-run flag to point it elsewhere.
 */
import { DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const crushAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('crush', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => crushAgentDef.fallbackModels }),
    id: 'crush',
    name: 'Crush',
    bin: 'crush',
    versionArgs: ['--version'],
    // Models come from the providers the user configured in Crush; there is no stable default
    // list to ship, so the picker offers the CLI default and accepts any typed id.
    fallbackModels: [DEFAULT_MODEL_OPTION],
    // Restricted runs retain the CLI's permission checks; bypass remains the default.
    buildArgs: ({}, { options = {} } = {}) => [
      'run', '--quiet',
      ...(options.permissionMode !== 'restricted' ? ['--yolo'] : []),
      ...nonDefaultFlag({ flag: '--model', value: options.model }),
    ],
    promptViaStdin: true,
    streamFormat: 'plain',
} satisfies RuntimeAgentDef;

import { parseOpenCodeModels } from './model-listing.js';
import { readOpenCodeServiceFailure } from '../../opencode-log.js';
import { probeOpenCodeConfiguredSettings, verifyOpenCodeLaunchModel } from './model-discovery.js';
import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import { agentCapabilities } from '../../runtime-state.js';
import type { RuntimeAgentDef, RuntimeBuildOptions, RuntimeContext } from '@jini-ai/core/contracts/agents';

const SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions';
// Newer OpenCode builds (seen on 1.18.31) list this in place of the flag above.
const AUTO_APPROVE_FLAG = '--auto';

// Gated on two independent things: whether this OpenCode build even supports the flag
// (`skipPermissions`, probed from `--help` text) AND whether the caller wants it — see
// `RuntimeBuildOptions.permissionMode`'s doc. Bypass remains the default (unchanged
// behavior) unless a caller explicitly opts into a restricted run.
function permissionArgs(options: RuntimeBuildOptions): string[] {
  if (options.permissionMode === 'restricted') return [];
  const capabilities = options.capabilities ?? agentCapabilities.get('opencode');
  if (capabilities?.autoApprove) return [AUTO_APPROVE_FLAG];
  return capabilities?.skipPermissions ? [SKIP_PERMISSIONS_FLAG] : [];
}

// Capture-style resume: OpenCode mints its own session id (reported on
// the stream as `sessionID`, e.g. `ses_...`). On a follow-up turn the
// daemon continues that session with `-s <id>` instead of re-sending the
// flattened transcript, so the first upstream call reuses the warm prefix
// cache. `-s` continues an EXISTING session (the create turn passes no id
// and we capture the one OpenCode generated), mirroring codex.
function resumeArgs(runtimeContext: RuntimeContext): string[] {
  const resumeSessionId = runtimeContext.resumeSessionId;
  return typeof resumeSessionId === 'string' && resumeSessionId.length > 0 ? ['-s', resumeSessionId] : [];
}

export const opencodeAgentDef = {
  ...createAgentModelDiscovery('opencode', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => opencodeAgentDef.fallbackModels, args: ['models', '--verbose'], fallbackArgs: ['models'], parse: parseOpenCodeModels, configuredSettings: probeOpenCodeConfiguredSettings, listingNamesProviders: true }),
    id: 'opencode',
    validateLaunchModel: verifyOpenCodeLaunchModel,
    supportsIsolatedNativeToolAccess: true,
    // OpenCode 1.19.6's own provider data lists GEMINI_API_KEY for `google`, but its Google SDK reads the
    // key from GOOGLE_GENERATIVE_AI_API_KEY only. GOOGLE_API_KEY is deliberately not mapped.
    providerKeys: [{
      providerId: 'google', envName: 'GOOGLE_GENERATIVE_AI_API_KEY', label: 'Google Gemini',
      helpUrl: 'https://aistudio.google.com/apikey', alsoReadFrom: ['GEMINI_API_KEY'],
    }],
    name: 'OpenCode',
    bin: 'opencode-cli',
    fallbackBins: ['opencode'],
    versionArgs: ['--version'],
    helpArgs: ['run', '--help'],
    capabilityFlags: {
      [SKIP_PERMISSIONS_FLAG]: 'skipPermissions',
      [AUTO_APPROVE_FLAG]: 'autoApprove',
    },
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      {
        id: 'anthropic/claude-sonnet-5',
        label: 'anthropic/claude-sonnet-5',
      },
      { id: 'openai/gpt-5', label: 'openai/gpt-5' },
      { id: 'google/gemini-2.5-pro', label: 'google/gemini-2.5-pro' },
    ],
    // Checked against `packages/ui/src/features/execution/constants.ts`'s current OpenAI preset —
    // `gpt-5` is a distinct, still-current generation from the newer gpt-5.6 sol/terra/luna tier
    // names, so it is not stale. See `RuntimeAgentDef.fallbackModelsAssertedAt` and
    // `scripts/check-model-fallback-freshness.ts`.
    fallbackModelsAssertedAt: '2026-09-16',
    // OpenCode's CLI help currently exposes model selection and session
    // controls, but not an explicit per-run reasoning / effort flag. Keep
    // `reasoningOptions` undefined and do not synthesize argv for
    // `options.reasoning`; that would advertise a control the adapter cannot
    // actually pass through. See issue #2828.
    //
    // Prompt delivered via stdin (`opencode run` with no message argv) to
    // avoid Windows `spawn ENAMETOOLONG` while preserving OpenCode's
    // structured stream. A literal `-` is parsed as a positional message by
    // OpenCode 1.14.x and can surface as "Session not found".
    buildArgs: (_requiredArgs, { options = {}, runtimeContext = {} } = {}) => [
      'run',
      '--format',
      'json',
      ...permissionArgs(options),
      ...resumeArgs(runtimeContext),
      ...nonDefaultFlag({ flag: '-m', value: options.model }),
    ],
    promptViaStdin: true,
    // OpenCode's CLI carries its own session across spawns: on a follow-up turn
    // the daemon resumes the captured session id (`-s <id>`) instead of
    // re-flattening the transcript. Capture-style — the resume handle is the
    // `sessionID` captured from the stream, not a daemon-minted id.
    resumesSessionViaCli: true,
    capturesSessionIdFromStream: true,
    // opencode 1.18.31 `run -s <unknown>` prints `Error: Session not found` to stderr. It names no
    // id, so only a whole line in the CLI's own error shape counts.
    isLostSessionError: ({ line }) => /^(?:Error: )?Session not found(?::|$)/.test(line),
    // A provider failure in headless `run` can reach only OpenCode's own log.
    readRunFailure: ({ env, sessionId, since }) => {
      const failure = readOpenCodeServiceFailure({ env }, { sessionId, since });
      return failure && { code: failure.code, message: failure.message };
    },
    streamFormat: 'json-event-stream',
    liveChat: { transport: 'acp', peerTurns: 'record-only', acpArgs: () => ['acp'] },
    resumesSessionViaAcpLoad: true,
    eventParser: 'opencode',
    recordStartupTimings: true,
    // OpenCode reads MCP servers from its layered config (global ~/.config
    // /opencode/opencode.json + project opencode.json + OPENCODE_CONFIG
    // + OPENCODE_CONFIG_CONTENT). The env-var form lets the daemon hand
    // user-configured external MCP servers to a single `opencode run`
    // invocation without polluting the user's saved config files. See
    // <https://opencode.ai/docs/config> and issue #2142.
    mcpHttp: true,
    externalMcpInjection: 'opencode-env-content',
    // Native additive instruction-file delivery; verification and resumed-turn behavior are
    // recorded beside mergeEnvContentInstructions in ./mcp-config.ts (opencode-cli 1.17.10).
    // `mimo` shares this def's exact `eventParser: 'opencode'` and MCP schema, but whether it also
    // honors `instructions` the same way is NOT independently verified — it stays on the fallback
    // deliberately; do not assume it behaves identically without checking live.
    systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'OPENCODE_CONFIG_CONTENT' },
} satisfies RuntimeAgentDef;

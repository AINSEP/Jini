import { execAgentFile } from '../../invocation.js';
import { parsePiModels } from '../../pi-models.js';
import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION, absolutePaths, nonDefaultFlag } from '../shared.js';
import { PICKER_REASONING_LEVEL_IDS, PICKER_REASONING_OPTIONS } from '../../core/model-discovery-shared.js';

const PI_DEFAULT_THINKING = 'medium';

/** A picker level passes through; no level, or a legacy one such as `default`, names pi's own default. */
function piThinkingLevel(reasoning: string | null | undefined): string {
  return reasoning && PICKER_REASONING_LEVEL_IDS.includes(reasoning) ? reasoning : PI_DEFAULT_THINKING;
}
import type {
  RuntimeAgentDef,
  RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

export const piAgentDef = {
  ...createAgentModelDiscovery('pi', { fallbackModels: (): readonly RuntimeModelOption[] => piAgentDef.fallbackModels }),
    mcpIsolation: 'no-client',
    id: 'pi',
    name: 'Pi',
    bin: 'pi',
    versionArgs: ['--version'],
    // On Windows, pi cold-starts in ~5s solo and 11–15s+ under parallel agent
    // detection load (Windows Defender scans its 593-file node_modules tree on
    // every spawn). The default 3s version-probe timeout is too tight; raise it
    // so detection doesn't silently abort before model discovery.
    versionProbeTimeoutMs: 15_000,
    // `pi --list-models` prints a whitespace table to stdout (verified installed version);
    // older versions wrote stderr, so retain that compatibility path.
    fetchModels: async ({ resolvedBin, env }) => {
      try {
        const { stdout, stderr } = await execAgentFile({ command: resolvedBin, args: ['--list-models'] }, { options: {
          env,
          timeout: 60_000, // Windows: 20s exceeded under parallel detection load
          maxBuffer: 8 * 1024 * 1024,
        } });
        const parsed = parsePiModels({ stdout: stdout || stderr });
        return parsed?.length ? parsed : null;
      } catch {
        return null;
      }
    },
    // Fallback models — the most commonly used providers/models when
    // `pi --list-models` fails or times out.
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      {
        id: 'anthropic/claude-sonnet-5',
        label: 'Claude Sonnet 5 (anthropic)',
      },
      { id: 'anthropic/claude-opus-5', label: 'Claude Opus 5 (anthropic)' },
      { id: 'openai/gpt-5', label: 'GPT-5 (openai)' },
      // `o4-mini` is stale — OpenAI's GPT-5.6 family replaced the old flagship/mini/nano naming
      // with named tiers (sol/terra/luna); `terra` is the mid tier `o4-mini` mapped to. See
      // `packages/ui/src/features/execution/constants.ts`'s OpenAI preset and
      // `scripts/check-model-fallback-freshness.ts`.
      { id: 'openai/gpt-5.6-terra', label: 'GPT-5.6 Terra (openai)' },
      { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (google)' },
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (google)' },
    ],
    // Asserted against `packages/ui/src/features/execution/constants.ts`'s current OpenAI preset
    // (gpt-5.6-sol/terra/luna). See `RuntimeAgentDef.fallbackModelsAssertedAt` and
    // `scripts/check-model-fallback-freshness.ts`.
    fallbackModelsAssertedAt: '2026-09-16',
    // Thinking level presets mapped to pi's --thinking flag. pi also accepts off, minimal and
    // max; the picker offers low through xhigh only (owner rule 2026-12-14).
    reasoningOptions: [...PICKER_REASONING_OPTIONS],
    // pi's own `DEFAULT_THINKING_LEVEL` (pi-coding-agent dist/core/defaults.js) is "medium", the
    // level a run got when --thinking was omitted. Pickers preselect it; buildArgs passes it.
    defaultReasoning: PI_DEFAULT_THINKING,
    // pi --model accepts patterns (sonnet, anthropic/claude-sonnet-4-5, openai/gpt-5:high); pass through.
    // pi's RPC mode drives the entire conversation over stdio JSON-RPC.
    // The daemon sends a `prompt` command and pi streams back typed events.
    // No prompt in argv — avoids ENAMETOOLONG and keeps the protocol clean.
    buildArgs: (_input, { extraAllowedDirs, options = {} } = {}) => {
      // pi supports --append-system-prompt for cwd and extra context. It's repeatable (pi merges
      // every occurrence), which is what lets this def push its own dir-hint values here AND the
      // caller's `systemPromptDelivery: 'append-flag'` overlay (declared below, dispatched
      // centrally by `@jini-ai/daemon`'s `resolveSystemPromptOverlayDelivery`) push a separate
      // occurrence carrying the overlay text — the two never collide or need to be merged by hand.
      // Pi has no --add-dir flag; absolute directories outside cwd enter as prompt hints
      // so its Read tool can discover skill and design-system assets.
      return ['--mode', 'rpc', ...nonDefaultFlag({ flag: '--model', value: options.model }), '--thinking', piThinkingLevel(options.reasoning), ...absolutePaths({ paths: extraAllowedDirs }).flatMap(d => ['--append-system-prompt', d])];
    },
    // Prompt is sent via RPC `prompt` command on stdin, not as a CLI arg.
    promptViaStdin: true,
    streamFormat: 'pi-rpc',
    liveChat: { transport: 'pi-rpc', peerTurns: 'record-only' },
    // pi's RPC `prompt` command supports an `images` field for multimodal
    // input (base64-encoded). The daemon attaches image paths to the
    // session so attachPiRpcSession can read and forward them.
    imageDelivery: 'native',
    // No `capabilityKey`: unlike `claude`'s probe-gated flag, this repeatable flag's presence is
    // already trusted unconditionally by this file's own pre-existing dir-hint usage above (no
    // `helpArgs`/`capabilityFlags` probe declared for pi at all) — the overlay delivery rides the
    // same trust, not a new assumption.
    systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt' },
    // No `externalMcpInjection`: pi has no MCP client, and never will by
    // design — its author has stated publicly that pi "does not and will not
    // support MCP" (MCP servers judged overkill and too much context overhead
    // for this CLI's scope). There is no config surface to inject a server
    // into; this is a permanent unwired, not a gap to close later.
} satisfies RuntimeAgentDef;

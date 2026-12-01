import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import type { RuntimeAgentDef, RuntimeModelOption } from '@jini-ai/core/contracts/agents';

// AMR is the vela CLI's ACP stdio mode. `vela agent run --runtime opencode`
// starts a private OpenCode server and forwards stream-json over ACP JSON-RPC.
// Required env (supplied by the host process environment):
//   VELA_RUNTIME_KEY  — OpenRouter (or compatible) API key
//   VELA_LINK_URL     — OpenAI-compatible endpoint, e.g. https://openrouter.ai/api/v1
//   VELA_OPENCODE_BIN — optional; absolute path to opencode when not on PATH
// See docs/new-agent-runtime-acp.md and the vela
// `specs/current/runtime/manual-agent-run-openrouter.md`.
//
// Model wiring notes:
//
//   1. vela rejects `session/prompt` until `session/set_model` has been
//      called, so AMR cannot accept the synthetic `default` model id —
//      attachAcpSession skips set_model whenever model === 'default'.
const VELA_MEDIA_MODEL_PREFIXES = ['gpt-image-', 'seedance-', 'doubao-seedance-', 'veo-', 'imagen-'];

function isVelaChatModelId(modelId: string): boolean {
  // Temporary chat-surface guard: Vela already lists media-generation models,
  // but this AMR runtime adapter currently drives only chat completions.
  // Remove this filter when AMR grows first-class image/video execution.
  const id = modelId.toLowerCase();
  return !VELA_MEDIA_MODEL_PREFIXES.some(prefix => id.startsWith(prefix));
}

export function parseVelaModelJson({ stdout }: { stdout: string }, _optional: Record<string, never> = {}
): RuntimeModelOption[] {
  const data = parseVelaModelJsonData({ stdout });
  return collectChatModels(data.map((item) => {
    const rawId = item && typeof item === 'object'
      ? (item as { id?: unknown }).id
      : null;
    return typeof rawId === 'string' ? rawId.trim() : '';
  }));
}

/** Validates the `{ source, data: [...] }` envelope and returns its `data` array. */
function parseVelaModelJsonData({ stdout }: { stdout: string }): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Invalid vela model JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid vela model JSON: expected object');
  }
  const source = (parsed as { source?: unknown }).source;
  if (source !== 'remote') {
    throw new Error(`Invalid vela model JSON source: expected remote, got ${String(source)}`);
  }
  const data = (parsed as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    throw new Error('Invalid vela model JSON: expected data array');
  }
  return data;
}

/** First occurrence of each non-empty chat model id, in discovered order. */
function collectChatModels(ids: ReadonlyArray<string | null>): RuntimeModelOption[] {
  const seen = new Set<string>();
  const models: RuntimeModelOption[] = [];
  for (const id of ids) {
    if (!id || seen.has(id) || !isVelaChatModelId(id)) continue;
    seen.add(id);
    models.push({ id, label: id });
  }
  return models;
}

export const amrAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('amr', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => amrAgentDef.fallbackModels, parse: ({ stdout }) => parseVelaModelJson({ stdout: 'remote' }) }),
  id: 'amr',
  name: 'AMR',
  bin: 'vela',
  versionArgs: ['--version'],
  // Fail closed when Vela's live catalog is unavailable. Stale static
  // fallbacks let users select models that link/opencode no longer accepts.
  fallbackModels: [] as RuntimeModelOption[],
  buildArgs: () => ['agent', 'run', '--runtime', 'opencode'],
  streamFormat: 'acp-json-rpc',
  // AMR is a genuine ACP-native def (same `acp-json-rpc` transport as devin/hermes/kilo/kimi/
  // kiro/reasonix/trae-cli/vibe), so it gets the caller's external MCP servers the same way those
  // 8 do: merged into the `session/new` `mcpServers` array. `buildMcpBridgeDelivery` dispatches on
  // this declared strategy alone, never on `def.id`, so this one field is the whole fix — no
  // `agent-executor.ts` change needed. Previously undeclared here only because this def was ported
  // after the other 8 and the field was missed, not because vela lacks the transport.
  externalMcpInjection: 'acp-merge',
  // vela resumes the upstream OpenCode session via ACP session/load across
  // turns (the OpenCode session store persists per conversation), so the daemon
  // captures the durable handle, skips the transcript resend on resume, and
  // maps vela's resume_failed onto the reseed path. See resumesSessionViaAcpLoad.
  resumesSessionViaAcpLoad: true,
  // Vela routes model selection through ACP's `session/set_model` and only
  // accepts ids that survived the `vela models` preflight check, so a
  // free-text "Custom" id silently fails at spawn. The model picker
  // surfaces the live Vela catalog instead.
  supportsCustomModel: false,
  // vela's ACP transport carries images as `resource_link` prompt blocks —
  // see `agent-protocol/acp/session-params.ts#buildPromptBlocks`, shared by
  // every `acp-json-rpc` def, confirmed live to receive `imagePaths` from
  // `agent-executor.ts#wireAcpLifecycle` for all 9 of them, not just AMR.
  imageDelivery: 'native',
  // Daemon-process env override for emergency operator pinning. Normal UI
  // selection comes from the live `vela models` catalog and is preflighted
  // before spawn.
  defaultModelEnvVar: 'VELA_DEFAULT_MODEL',
  // Vela/OpenCode can spend extended stretches silent while the upstream
  // provider is still working. Keep the outer chat watchdog aligned with the
  // 30-minute ACP stage timeout so the daemon does not fail the run first.
  inactivityTimeoutMs: 30 * 60 * 1000,
} satisfies RuntimeAgentDef;

import type { ModelPricing, TokenEvidence } from './model-broker-types.js';
import { record, type WireRecord } from './model-broker-validate.js';

export const emptyEvidence: TokenEvidence = Object.freeze({
  inputTokens: null, outputTokens: null, totalTokens: null, cachedReadTokens: 0,
  cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, unpriceable: false,
});

export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1e9 ? value : null;
}

function optionalCount(value: unknown): number | null {
  return value === undefined ? 0 : count(value);
}

function badOptionalDetails(value: unknown): boolean {
  return value != null && record(value) === undefined;
}

export function openAiUsage(usage: WireRecord): TokenEvidence {
  const prompt = record(usage.prompt_tokens_details);
  const completion = record(usage.completion_tokens_details);
  const cached = optionalCount(prompt?.cached_tokens);
  const reasoning = optionalCount(completion?.reasoning_tokens);
  const output = count(usage.completion_tokens);
  return {
    ...emptyEvidence, inputTokens: count(usage.prompt_tokens), outputTokens: output,
    totalTokens: count(usage.total_tokens), cachedReadTokens: cached ?? 0,
    unpriceable: unpriceableOpenAi({ usage, cached, reasoning, output }),
  };
}

function unpriceableOpenAi({ usage, cached, reasoning, output }: {
  usage: WireRecord; cached: number | null; reasoning: number | null; output: number | null;
}): boolean {
  if (badOptionalDetails(usage.prompt_tokens_details) || badOptionalDetails(usage.completion_tokens_details)) return true;
  if (cached === null || reasoning === null || (output !== null && reasoning > output)) return true;
  // Reasoning is already part of completion_tokens. Audio is included too, but has no rate here.
  return [usage.prompt_tokens_details, usage.completion_tokens_details].some(hasAudioTokens);
}

function hasAudioTokens(value: unknown): boolean {
  return optionalCount(record(value)?.audio_tokens) !== 0;
}

function containsUnsupportedModality(value: unknown): boolean {
  if (value === undefined) return false;
  return !Array.isArray(value) || value.some(entry => record(entry)?.modality !== 'TEXT');
}

function unsupportedGoogleUsage(usage: WireRecord): boolean {
  if (optionalCount(usage.toolUsePromptTokenCount) !== 0) return true;
  const tiers = ['standard', 'unspecified', 'STANDARD', 'SERVICE_TIER_UNSPECIFIED'];
  if (usage.serviceTier !== undefined && !tiers.some(tier => tier === usage.serviceTier)) return true;
  return [usage.promptTokensDetails, usage.cacheTokensDetails, usage.candidatesTokensDetails].some(containsUnsupportedModality);
}

export function googleUsage(usage: WireRecord): TokenEvidence {
  const candidates = count(usage.candidatesTokenCount);
  const thoughts = optionalCount(usage.thoughtsTokenCount);
  const cached = optionalCount(usage.cachedContentTokenCount);
  return {
    ...emptyEvidence, inputTokens: count(usage.promptTokenCount), totalTokens: count(usage.totalTokenCount),
    // Gemini reports thoughts independently from visible candidate output.
    outputTokens: candidates === null || thoughts === null ? null : candidates + thoughts,
    cachedReadTokens: cached ?? 0,
    unpriceable: cached === null || unsupportedGoogleUsage(usage),
  };
}

const ANTHROPIC_USAGE_KEYS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens',
  'cache_creation', 'server_tool_use', 'service_tier', 'inference_geo', 'iterations'] as const;
type AnthropicUsageKey = typeof ANTHROPIC_USAGE_KEYS[number];
export type AnthropicUsage = Partial<Record<AnthropicUsageKey, unknown>>;

export function updateAnthropicUsage({ prior, next }: { prior: AnthropicUsage; next: WireRecord }): AnthropicUsage {
  const updated = { ...prior };
  for (const key of ANTHROPIC_USAGE_KEYS) {
    if (Object.hasOwn(next, key)) updated[key] = next[key];
  }
  return updated;
}

function hasAnthropicExtras(usage: AnthropicUsage): boolean {
  if (usage.service_tier != null && usage.service_tier !== 'standard') return true;
  if (usage.inference_geo != null && usage.inference_geo !== 'global') return true;
  if (usage.iterations != null && (!Array.isArray(usage.iterations) || usage.iterations.length > 0)) return true;
  const tools = record(usage.server_tool_use);
  return tools !== undefined && Object.values(tools).some(value => count(value) !== 0);
}

export function anthropicUsage(usage: AnthropicUsage): TokenEvidence {
  const uncached = count(usage.input_tokens);
  const cached = optionalCount(usage.cache_read_input_tokens);
  const written = optionalCount(usage.cache_creation_input_tokens);
  const cache = record(usage.cache_creation);
  const write5m = optionalCount(cache?.ephemeral_5m_input_tokens);
  const write1h = optionalCount(cache?.ephemeral_1h_input_tokens);
  const cacheWrite5mTokens = write5m ?? 0;
  const cacheWrite1hTokens = write1h ?? 0;
  return {
    ...emptyEvidence, inputTokens: inclusiveInput({ uncached, cached, written }),
    outputTokens: count(usage.output_tokens), cachedReadTokens: cached ?? 0, cacheWrite5mTokens, cacheWrite1hTokens,
    unpriceable: written !== cacheWrite5mTokens + cacheWrite1hTokens || hasAnthropicExtras(usage)
      || write5m === null || write1h === null || badOptionalDetails(usage.cache_creation),
  };
}

function inclusiveInput({ uncached, cached, written }: { uncached: number | null; cached: number | null; written: number | null }): number | null {
  // Anthropic's input_tokens excludes both cache categories.
  return uncached === null || cached === null || written === null ? null : uncached + cached + written;
}

const RATE_DECIMAL = /^(\d{1,30})(?:\.(\d{1,30}))?$/;
const RATE_SCALE = 10n ** 30n;

function weightedRate({ tokens, rate }: { tokens: number; rate: string | undefined }): bigint | null {
  if (tokens === 0) return 0n;
  const match = typeof rate === 'string' ? RATE_DECIMAL.exec(rate) : null;
  if (!match) return null;
  return BigInt(tokens) * BigInt(match[1]! + (match[2] ?? '').padEnd(30, '0'));
}

function roundMicros(weighted: bigint): string {
  const half = RATE_SCALE / 2n;
  const remainder = weighted % RATE_SCALE;
  const whole = weighted / RATE_SCALE;
  // The USD-to-micro-USD factor cancels the per-million-token divisor.
  const roundUp = remainder > half || (remainder === half && whole % 2n === 1n);
  return (roundUp ? whole + 1n : whole).toString();
}

export function estimateMicros({ usage, pricing }: { usage: TokenEvidence; pricing: ModelPricing | null }): string | null {
  if (!pricing || usage.unpriceable || usage.inputTokens === null || usage.outputTokens === null) return null;
  const uncached = usage.inputTokens - usage.cachedReadTokens - usage.cacheWrite5mTokens - usage.cacheWrite1hTokens;
  if (uncached < 0) return null;
  const parts = [
    weightedRate({ tokens: uncached, rate: pricing.inputUsdPerMTok }),
    weightedRate({ tokens: usage.outputTokens, rate: pricing.outputUsdPerMTok }),
    weightedRate({ tokens: usage.cachedReadTokens, rate: pricing.cachedInputUsdPerMTok }),
    weightedRate({ tokens: usage.cacheWrite5mTokens, rate: pricing.cacheWriteUsdPerMTok?.['5m'] }),
    weightedRate({ tokens: usage.cacheWrite1hTokens, rate: pricing.cacheWriteUsdPerMTok?.['1h'] }),
  ];
  let total = 0n;
  for (const part of parts) {
    if (part === null) return null;
    total += part;
  }
  return roundMicros(total);
}

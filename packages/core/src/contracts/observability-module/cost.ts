/** @file Money spent on AI, always with where the figure came from. Draft, see `./index.ts`. */
import type { AiCostSource } from '../ai-trace/index.js';

/** One cost. An unknown cost is `null` where this is used, never `0` and never a silent guess. */
export interface AiCost {
  readonly usd: number;
  /** `'provider'`: the provider reported it. `'estimated'`: computed from a price list. */
  readonly source: AiCostSource;
  /** Which price list an estimate came from. Absent on a provider's own figure. */
  readonly priceListVersion?: string;
}

/** Summed cost. Reported and estimated money are never added together, so no single total can
 * hide an estimate; a page that shows a sum has to mark it itself. */
export interface AiCostTotals {
  /** `null` when no run in the range had a reported cost. */
  readonly providerUsd: number | null;
  /** `null` when nothing was estimated, including when the host passed no price list. */
  readonly estimatedUsd: number | null;
  /** Runs whose cost is unknown and so missing from both sums. */
  readonly runsWithoutCost: number;
}

/** Dollars per million tokens, as decimal strings so a price keeps its exact written value. */
export interface AiModelPrice {
  readonly provider: string;
  readonly model: string;
  readonly inputUsdPerMTok?: string;
  readonly outputUsdPerMTok?: string;
  readonly cachedInputUsdPerMTok?: string;
  readonly cacheWriteUsdPerMTok?: string;
}

/** Supplied by the host. Passing one is what turns estimates on. */
export interface AiPriceList {
  /** Kept with every estimate made from it, for example the date the prices were read. */
  readonly version: string;
  readonly prices: readonly AiModelPrice[];
}

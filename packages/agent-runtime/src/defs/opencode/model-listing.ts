import type { RuntimeModelOption } from '@jini-ai/core/contracts/agents';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

// Verbose output adds a JSON object after each top-level provider/model heading.
const MODEL_HEADING = /^([\w.-]+\/[^\s"{}]+)[\t ]*\r?$/m;

function reportedRate(value: unknown): number | undefined {
  // The CLI also uses zero for missing pricing, so a zero alone cannot establish a free rate.
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function modelCost(metadata: string): RuntimeModelOption['cost'] {
  if (!metadata.trim()) return undefined;
  try {
    const row = JSON.parse(metadata) as { cost?: { input?: unknown; output?: unknown } } | null;
    const cost = row?.cost ?? {};
    const input = reportedRate(cost.input);
    const output = reportedRate(cost.output);
    if (input === undefined && output === undefined) return undefined;
    return { ...(input === undefined ? {} : { input }), ...(output === undefined ? {} : { output }) };
  } catch {
    // Metadata is optional. A malformed object does not invalidate the model heading.
    return undefined;
  }
}

export function parseOpenCodeModels({ stdout }: { stdout: string }): RuntimeModelOption[] {
  const parts = stdout.split(MODEL_HEADING);
  const models: RuntimeModelOption[] = [DEFAULT_MODEL_OPTION];
  const seen = new Set<string>();
  for (let index = 1; index < parts.length; index += 2) {
    const id = parts[index]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const cost = modelCost(parts[index + 1] ?? '');
    models.push({ id, label: id, ...(cost === undefined ? {} : { cost }) });
  }
  return models;
}

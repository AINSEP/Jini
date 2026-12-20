import type { RuntimeModelOption } from '@jini-ai/core/contracts/agents';
import type { DetectedAgent } from './types.js';

const inventoryProjections = new WeakMap<DetectedAgent, DetectedAgent>();

export function inventoryAgent(agent: DetectedAgent): DetectedAgent {
  const cached = inventoryProjections.get(agent);
  // Keep the same published object when detection reuses a fresh cached result.
  if (cached) return cached;
  const models = inventoryLabels(agent.models);
  const projected = models === agent.models ? agent : { ...agent, models };
  inventoryProjections.set(agent, projected);
  return projected;
}

/** Preserve original labels where possible and keep all selectable runtime IDs. */
function inventoryLabels(models: RuntimeModelOption[]): RuntimeModelOption[] {
  const reserved = new Set(models.map(model => model.label));
  // Unique labels need no copy or transformation.
  if (reserved.size === models.length) return models;
  const seen = new Set<string>();
  return models.map(model => {
    // Keep the first occurrence unchanged so existing picker labels remain stable.
    if (!seen.has(model.label)) {
      seen.add(model.label);
      return model;
    }
    const base = `${model.label} (${model.id})`;
    let label = base;
    let suffix = 2;
    // An upstream label can already look like our generated label.
    while (reserved.has(label) || seen.has(label)) {
      label = `${base} (${suffix++})`;
    }
    seen.add(label);
    return { ...model, label };
  });
}

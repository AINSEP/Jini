import { defineJiniFeature, type JiniFeature } from './feature.js';

/** A feature's dependencies supply its default selection. The activation planner checks the grants. */
export function configuredFeature(options: unknown, feature: JiniFeature): JiniFeature {
  return defineJiniFeature({ ...feature, defaultOn: options !== undefined });
}

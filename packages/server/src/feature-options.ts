import { defineJiniFeature, type JiniFeature } from './feature.js';

/** Thrown when a feature is activated without the host-supplied options it cannot default. */
export function requireOptions<T>(value: T | undefined, featureId: string, optionPath: string): T {
  if (value === undefined) {
    throw new Error(
      `jini: feature "${featureId}" is active but "${optionPath}" was not supplied — ` +
        `this feature has no zero-config default. Supply it, or disable "${featureId}".`,
    );
  }
  return value;
}

/** A feature's dependencies supply its default selection. The activation planner checks the grants. */
export function configuredFeature(options: unknown, feature: JiniFeature): JiniFeature {
  return defineJiniFeature({ ...feature, defaultOn: options !== undefined });
}

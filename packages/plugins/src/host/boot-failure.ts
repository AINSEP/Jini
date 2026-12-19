/** Discovery faults carry only the phase and a bounded, path-safe installed identity. */
export class PluginDiscoveryFault extends Error {
  readonly phase: string;
  readonly pluginId?: string;
  readonly code?: string;

  constructor({ phase, pluginId, message, code }: { phase: string; pluginId?: string; message: string; code?: unknown }) {
    super(message);
    this.name = 'PluginDiscoveryFault';
    this.phase = phase;
    // Preserve Node's errno contract without carrying the raw exception or pathname.
    if (typeof code === 'string' && /^E[A-Z0-9]{2,15}$/.test(code)) this.code = code;
    // Install slot names can come from the filesystem. Never interpolate a raw path or filename.
    if (pluginId && /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/i.test(pluginId) && pluginId.length <= 128) this.pluginId = pluginId;
  }
}

export function pluginFailureStep(failure: unknown, fallback: string): string {
  // Only discovery's typed boundary may supply a phase or identity for the incident.
  if (!(failure instanceof PluginDiscoveryFault)) return fallback;
  return failure.pluginId ? `${failure.phase} for plugin '${failure.pluginId}'` : failure.phase;
}

export class PluginProviderError extends Error {
  constructor(required: { message: string }, _optional: Record<string, never> = {}) {
    super(required.message); this.name = 'PluginProviderError';
  }
}

/** Only host validation failures are translated by the packaged loader. */
export class InvalidProviderPortError extends PluginProviderError {}

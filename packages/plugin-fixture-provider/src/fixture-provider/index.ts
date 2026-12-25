/** Small conformance fixture, not a vendor adapter. Evaluation and setup allocate no resources. */
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';

export default {
  definition: {
    setup(sdk: PluginSdk): void {
      sdk.providers.register({ contract: 'fixture', id: 'fixture', contractVersion: 1,
        factory({ value }, _optional = {}) {
          return {
            port: { read: (_required: Record<string, never>, _options: Record<string, never> = {}) => value },
            dispose(_required, _options = {}) { value = undefined; },
          };
        },
      });
    },
  },
};

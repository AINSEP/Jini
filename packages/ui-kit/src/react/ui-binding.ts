import { useOverlayContainer } from './Kit.hooks.js';
import { SecretInput } from './SecretInput.js';
import { useSecretReveal } from './secret-reveal.hooks.js';

/** Default implementations for the host's UI package binding. */
export const uiKit = {
  components: { SecretInput },
  hooks: { useOverlayContainer, useSecretReveal },
};

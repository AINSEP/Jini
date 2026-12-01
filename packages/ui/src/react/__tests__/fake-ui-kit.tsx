import { useState } from 'react';
import type { SecretReveal, UiKit } from '../kit.js';

/** Minimal in-memory kit for package-local UI tests. */
export const fakeUiKit: UiKit = {
  components: {
    // A stored secret is never the viewer's own login password, so the fake declares "new-password"
    // (the token host credential-input scans require); password managers must not autofill it.
    SecretInput: ({ label, value, onChange, ref }) => (
      <input type="password" aria-label={label} value={value as string | undefined} onChange={onChange} ref={ref} autoComplete="new-password" />
    ),
  },
  hooks: {
    useOverlayContainer: () => document.body,
    useSecretReveal: ({ labels }): SecretReveal => {
      const [revealed, setRevealed] = useState(false);
      return { revealed, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? labels.hide : labels.show, toggle: () => setRevealed(!revealed) };
    },
  },
};

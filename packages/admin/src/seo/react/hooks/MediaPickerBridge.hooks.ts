import { useEffect, useRef, useState } from 'react';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { describeAdminActionFailure, useAdminRecoveryReporter } from '../../../core/react/bind-react.js';
import type { SeoMediaPickerSlotProps } from '../options.js';
import type { SeoMediaSelection } from '../../models.js';
import { useSeoPorts } from './SeoPorts.hooks.js';

export function useMediaPickerBridge(required: SeoMediaPickerSlotProps, {
  reporter: injectedReporter,
}: { reporter?: Pick<ErrorReporter, 'record'> | undefined } = {}): { error: string | null; cancel: () => void } {
  const { mediaPicker } = useSeoPorts();
  const inheritedReporter = useAdminRecoveryReporter();
  const reporter = injectedReporter ?? inheritedReporter;
  const callbacks = useRef(required);
  callbacks.current = required;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!mediaPicker) { setError('Media picker unavailable'); return undefined; }
    const abort = new AbortController();
    setError(null);
    async function pick(): Promise<void> {
      try {
        const item = await mediaPicker!.pick({ accept: callbacks.current.accept ?? ['image/*'] }, { signal: abort.signal });
        if (abort.signal.aborted) return;
        if (item) callbacks.current.onSelect(item as SeoMediaSelection);
        else callbacks.current.onCancel();
      } catch (error) {
        if (abort.signal.aborted) return;
        const message = 'The media library could not open.';
        setError(describeAdminActionFailure({ error, message, step: 'Open media picker', operation: 'seo.media.pick' }, { reporter }));
      }
    }
    void pick();
    return () => abort.abort();
  }, [mediaPicker, reporter]);
  return { error, cancel: () => callbacks.current.onCancel() };
}

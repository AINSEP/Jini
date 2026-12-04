import type { ReactElement } from 'react';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { useMediaPickerBridge } from '../hooks/MediaPickerBridge.hooks.js';
import type { SeoMediaPickerSlotProps } from '../options.js';
/** The shared picker service owns its UI; this consumer never renders a second picker. */
export function MediaPickerBridge({ useMediaPickerBridgeHook = useMediaPickerBridge, reporter, ...props }: SeoMediaPickerSlotProps & {
  useMediaPickerBridgeHook?: typeof useMediaPickerBridge; reporter?: Pick<ErrorReporter, 'record'>;
}): ReactElement {
  const { error, cancel } = useMediaPickerBridgeHook(props, { reporter });
  return <>{error && <div role="alert">{error}<button type="button" onClick={cancel}>Cancel</button></div>}</>;
}

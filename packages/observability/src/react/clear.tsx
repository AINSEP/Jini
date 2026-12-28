/** @file The button that clears what was recorded. It is there only when the host can both clear and
 * ask the person first. */
import { useState, type ReactNode } from 'react';
import type { ObservabilityPageData, ObservabilityUiSlots } from '@jini-ai/core/contracts/observability-module';
import { failureOf, type ReadFailure } from './model.js';
import { Failure } from './row-list.js';

interface ClearState {
  readonly busy: boolean;
  readonly removed?: number;
  readonly failure?: ReadFailure;
}

export function ClearRecorded({ data, slots, onCleared }: {
  data: ObservabilityPageData; slots: ObservabilityUiSlots<ReactNode>; onCleared: () => void;
}) {
  const { translate, confirm } = slots;
  const [state, setState] = useState<ClearState>({ busy: false });
  if (data.clearTrace === undefined || confirm === undefined) return null;
  const clear = async () => {
    setState({ busy: true });
    try {
      const agreed = await confirm({
        title: translate('Clear recorded data'),
        message: translate('Everything recorded so far is removed, in every time range. This cannot be undone.'),
        confirmLabel: translate('Clear'),
      });
      if (!agreed) return setState({ busy: false });
      const { removed } = await data.clearTrace!();
      setState({ busy: false, removed });
      onCleared();
    } catch (error) {
      setState({ busy: false, failure: failureOf(error, 'observability_clear_failed') });
    }
  };
  return (
    <div className="jini-obs-actions">
      {state.failure === undefined ? null : <Failure failure={state.failure} retry={() => void clear()} translate={translate} />}
      {state.removed === undefined ? null : <p role="status" className="jini-obs-status">{translate('Recorded data was cleared.')}</p>}
      <button type="button" className="jini-obs-button jini-obs-button--danger" disabled={state.busy} onClick={() => void clear()}>{translate('Clear recorded data')}</button>
    </div>
  );
}

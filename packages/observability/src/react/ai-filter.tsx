/** @file Narrowing an AI panel to one agent, one model or one result. The panel holds what is picked,
 * since its read needs it first. */
import type { AiRunOutcome } from '@jini-ai/core/contracts/ai-trace';
import { Choice, unnarrowed, useWorthFiltering } from './filters.js';
import type { ReadState } from './use-read.js';

export interface AiPicked {
  readonly agentId: string;
  readonly model: string;
  readonly outcome: string;
}

export const ANY_AI: AiPicked = { agentId: '', model: '', outcome: '' };

/** Every result, not those of the listed runs: an older failed run may be past the row limit. */
const OUTCOMES = Object.keys({ succeeded: true, failed: true, cancelled: true } satisfies Record<AiRunOutcome, true>);

export const aiQuery = ({ agentId, model, outcome }: AiPicked) => ({
  ...(agentId === '' ? {} : { agentId }), ...(model === '' ? {} : { model }),
  ...(outcome === '' ? {} : { outcome: outcome as AiRunOutcome }),
});

export const aiKey = ({ agentId, model, outcome }: AiPicked) => JSON.stringify([agentId, model, outcome]);

export const narrowedAi = ({ agentId, model, outcome }: AiPicked) => agentId !== '' || model !== '' || outcome !== '';

export function AiFilters({ picked, pick, state, translate, byResult = false, useWorthFilteringHook = useWorthFiltering }: {
  picked: AiPicked;
  pick: (picked: AiPicked) => void;
  state: ReadState<{ readonly rows: readonly { readonly agentId: string; readonly model: string | null }[] }>;
  translate: (key: string) => string;
  /** Offers the result too, for a list of single runs. */
  byResult?: boolean | undefined;
  useWorthFilteringHook?: typeof useWorthFiltering | undefined;
}) {
  const rows = unnarrowed(state, narrowedAi(picked));
  const worth = useWorthFilteringHook(state, narrowedAi(picked));
  return (
    <div className="jini-obs-filters">
      <Choice label="Agent" all="All agents" picked={picked.agentId} pick={agentId => pick({ ...picked, agentId })}
        found={rows?.map(row => row.agentId)} translate={translate} />
      <Choice label="Model" all="All models" picked={picked.model} pick={model => pick({ ...picked, model })}
        found={rows?.flatMap(row => (row.model === null ? [] : [row.model]))} translate={translate} />
      {byResult && worth ? (
        <Choice label="Result" all="All results" picked={picked.outcome} pick={outcome => pick({ ...picked, outcome })}
          found={OUTCOMES} translate={translate} text={translate} />
      ) : null}
    </div>
  );
}

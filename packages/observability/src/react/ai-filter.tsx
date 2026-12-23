/** @file Narrowing an AI panel to one agent or one model. The panel holds what is picked, since its
 * read needs it first. */
import { Choice } from './filters.js';
import type { ReadState } from './use-read.js';

export interface AiPicked {
  readonly agentId: string;
  readonly model: string;
}

export const ANY_AI: AiPicked = { agentId: '', model: '' };

export const aiQuery = ({ agentId, model }: AiPicked) => ({
  ...(agentId === '' ? {} : { agentId }), ...(model === '' ? {} : { model }),
});

export const aiKey = ({ agentId, model }: AiPicked) => JSON.stringify([agentId, model]);

export const narrowedAi = ({ agentId, model }: AiPicked) => agentId !== '' || model !== '';

export function AiFilters({ picked, pick, state, translate }: {
  picked: AiPicked;
  pick: (picked: AiPicked) => void;
  state: ReadState<{ readonly rows: readonly { readonly agentId: string; readonly model: string | null }[] }>;
  translate: (key: string) => string;
}) {
  const rows = state.value?.rows ?? [];
  const shared = { loading: state.loading, translate };
  return (
    <div className="jini-obs-filters">
      <Choice label="Agent" all="All agents" picked={picked.agentId} pick={agentId => pick({ ...picked, agentId })}
        found={rows.map(row => row.agentId)} {...shared} />
      <Choice label="Model" all="All models" picked={picked.model} pick={model => pick({ ...picked, model })}
        found={rows.flatMap(row => (row.model === null ? [] : [row.model]))} {...shared} />
    </div>
  );
}

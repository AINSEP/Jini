/** @file Narrowing a panel to one of the app's processes. */
import { Choice } from './filters.js';
import type { ReadState } from './use-read.js';

export const roleQuery = (role: string) => (role === '' ? {} : { roles: [role] });

export function ProcessChoice({ role, pick, state, translate }: {
  role: string;
  pick: (role: string) => void;
  state: ReadState<{ readonly rows: readonly { readonly role: string }[] }>;
  translate: (key: string) => string;
}) {
  return (
    <div className="jini-obs-filters">
      <Choice label="Process" all="All processes" picked={role} pick={pick} found={(state.value?.rows ?? []).map(row => row.role)}
        loading={state.loading} translate={translate} />
    </div>
  );
}

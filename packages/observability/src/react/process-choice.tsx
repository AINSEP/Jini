/** @file Narrowing a panel to one of the app's processes. */
import { Choice, unnarrowed } from './filters.js';
import type { ReadState } from './use-read.js';

export const roleQuery = (role: string): { roles?: never } | { roles: string[] } => (role === '' ? {} : { roles: [role] });

export function ProcessChoice({ role, pick, state, translate }: {
  role: string;
  pick: (role: string) => void;
  state: ReadState<{ readonly rows: readonly { readonly role: string }[] }>;
  translate: (key: string) => string;
}) {
  return (
    <div className="jini-obs-filters">
      <Choice label="Process" all="All processes" picked={role} pick={pick} found={unnarrowed(state, role !== '')?.map(row => row.role)}
        translate={translate} />
    </div>
  );
}

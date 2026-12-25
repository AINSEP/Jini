/** @file A standalone "Add connector" button that opens the save-to-folder form. */

import { useState } from 'react';
import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import { ConnectorFilesForm } from './ConnectorFilesForm.js';
import { defaultConnectorLabels, resolveCopy } from './copy.js';
import type { ConnectorErrorText } from './error-text.js';
import type { ConnectorsKit } from './kit.js';
import type { ConnectorsCopy } from '../ports/index.js';

export interface AddConnectorDialogProps {
  readonly save: SaveConnectorFiles;
  readonly kit: Pick<ConnectorsKit, 'Dialog'>;
  readonly copy?: ConnectorsCopy | undefined;
  /** The host's wording for a failure code. */
  readonly errorText?: ConnectorErrorText | undefined;
}

export function AddConnectorDialog({ save, kit: { Dialog }, copy, errorText }: AddConnectorDialogProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const labels = copy === undefined ? defaultConnectorLabels : resolveCopy(copy);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{labels.addConnectorAction}</button>
      {open ? (
        <Dialog
          open
          title={labels.addConnectorAction}
          closeLabel={labels.closeAction}
          closeAsIcon
          className="jini-connectors-dialog"
          // Keep the result visible while a file write is outstanding.
          pending={saving}
          onClose={() => setOpen(false)}
        >
          <ConnectorFilesForm save={save} copy={labels} errorText={errorText} onSavingChange={setSaving} onDone={() => setOpen(false)} />
        </Dialog>
      ) : null}
    </>
  );
}

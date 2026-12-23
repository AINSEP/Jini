/** @file A standalone "Add connector" button that opens the save-to-folder form. */

import { Dialog } from '@jini-ai/ui-kit/react';
import { useState } from 'react';
import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import { ConnectorFilesForm } from './ConnectorFilesForm.js';
import { defaultConnectorLabels, resolveCopy } from './copy.js';
import type { ConnectorErrorText } from './error-text.js';
import type { ConnectorsCopy } from '../ports/index.js';

export interface AddConnectorDialogProps {
  readonly save: SaveConnectorFiles;
  readonly copy?: ConnectorsCopy | undefined;
  /** The host's wording for a failure code. */
  readonly errorText?: ConnectorErrorText | undefined;
}

export function AddConnectorDialog({ save, copy, errorText }: AddConnectorDialogProps) {
  const [open, setOpen] = useState(false);
  const labels = copy === undefined ? defaultConnectorLabels : resolveCopy(copy);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{labels.addConnectorAction}</button>
      {open ? (
        <Dialog open title={labels.addConnectorAction} closeLabel={labels.closeAction} className="jini-connectors-dialog" onClose={() => setOpen(false)}>
          <ConnectorFilesForm save={save} copy={labels} errorText={errorText} onDone={() => setOpen(false)} />
        </Dialog>
      ) : null}
    </>
  );
}

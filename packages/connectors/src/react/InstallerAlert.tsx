/** @file The installer's last failure, with its stable code and a retry. */

import type { ResolvedConnectorsCopy } from './copy.js';
import type { UseConnectorInstallerResult } from './hooks.js';

export function InstallerAlert({ installer, copy }: { installer: UseConnectorInstallerResult; copy: ResolvedConnectorsCopy }) {
  const failure = installer.failure;
  if (failure === undefined) return null;
  const message = failure.code === 'CONNECTOR_INVALID_URL' ? copy.invalidUrl : failure.message;
  return (
    <div className="jini-connectors-page__error" role="alert">
      <span>{message}</span>{' '}
      <code>{failure.code}</code>{' '}
      <button type="button" onClick={installer.refresh}>{copy.retryAction}</button>
    </div>
  );
}

/** @file The installer's last failure, with its stable code and a retry. */

import type { ResolvedConnectorsCopy } from './copy.js';
import type { ConnectorErrorText } from './error-text.js';
import type { UseConnectorInstallerResult } from './hooks.js';

export function InstallerAlert({ installer, copy, errorText }: {
  installer: UseConnectorInstallerResult;
  copy: ResolvedConnectorsCopy;
  errorText?: ConnectorErrorText | undefined;
}) {
  const failure = installer.failure;
  if (failure === undefined) return null;
  const target = installer.failureTargetId;
  const retrying = target !== undefined && (installer.pendingIds?.has(target) || installer.checkingIds?.has(target));
  const builtIn = failure.code === 'CONNECTOR_INVALID_URL' ? copy.invalidUrl : failure.message;
  const message = errorText?.(failure.code, failure) ?? builtIn;
  return (
    <div className="jini-connectors-page__error" role="alert">
      <span>{message}</span>{' '}
      <code>{failure.code}</code>{' '}
      <button type="button" disabled={retrying} onClick={installer.retry ?? installer.refresh}>{copy.retryAction}</button>
    </div>
  );
}

/** True when the last failure came from an action on one of these listing, URL or connection ids. */
export function failedOn(installer: UseConnectorInstallerResult, ...ids: readonly (string | undefined)[]): boolean {
  const target = installer.failureTargetId;
  return installer.failure !== undefined && target !== undefined && ids.includes(target);
}

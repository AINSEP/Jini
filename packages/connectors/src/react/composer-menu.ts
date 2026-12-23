/**
 * @file A "Connectors" submenu for a chat composer's "+" menu. The returned item has the shape of
 * `@jini-ai/chat`'s `ComposerPlusItem`, declared here so this package does not depend on chat.
 */

import type { ReactNode } from 'react';
import type { ConnectorError } from '../core/errors.js';
import type { ConnectorInstaller, ConnectorsCopy, InstalledConnector } from '../ports/index.js';
import { resolveCopy } from './copy.js';
import { failureText, type ConnectorErrorText } from './error-text.js';
import { useConnectorInstaller } from './hooks.js';
import { useMemo } from 'react';
import { useOptionalConnectorUiPorts } from './context.js';
import { withScope } from './scope.js';

export interface ConnectorsMenuRow {
  id: string;
  label: string;
  icon?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
}

export interface ConnectorsMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  submenu: readonly ConnectorsMenuRow[];
}

export interface ConnectorsMenuItemProps {
  readonly installed: readonly InstalledConnector[];
  readonly copy: ConnectorsCopy;
  readonly onAdd: () => void;
  readonly onManage: () => void;
  /** Runs when the submenu opens. */
  readonly onOpen?: (() => void) | undefined;
  /** Without it there are no switches. */
  readonly onToggle?: ((id: string, enabled: boolean) => void | Promise<void>) | undefined;
  readonly pendingIds?: ReadonlySet<string> | undefined;
  /** Tests an offline or failed connection again; without it that row opens Manage. */
  readonly onRetry?: ((id: string) => void | Promise<void>) | undefined;
  readonly checkingIds?: ReadonlySet<string> | undefined;
  readonly failure?: ConnectorError | undefined;
  /** The host's wording for a failure code. */
  readonly errorText?: ConnectorErrorText | undefined;
  readonly icon?: ReactNode;
}

/** An offline or broken connection, with why, its code and Retry where the host can test it. */
function brokenRow(row: InstalledConnector, props: ConnectorsMenuItemProps): ConnectorsMenuRow {
  const id = `connector-${row.id}`;
  const copy = resolveCopy(props.copy);
  const status = row.status === 'offline' ? copy.offlineStatus : copy.errorStatus;
  const why = row.reason === undefined ? status : `${status}: ${row.reason}`;
  const label = `${row.title} (${row.code === undefined ? why : `${why} ${row.code}`})`;
  const { onRetry } = props;
  if (!onRetry) return { id, label, onSelect: props.onManage };
  return { id, label: `${label} · ${copy.retryAction}`, onSelect: () => onRetry(row.id) };
}

// A connection that cannot be used right now says so in words, and has no switch.
function statusRow(row: InstalledConnector, props: ConnectorsMenuItemProps): ConnectorsMenuRow | undefined {
  const id = `connector-${row.id}`;
  const copy = resolveCopy(props.copy);
  if (props.checkingIds?.has(row.id) || row.status === 'checking') {
    return { id, label: `${row.title} (${copy.checkingStatus})`, disabled: true, onSelect: () => {} };
  }
  // A switch would read as "on" for a connection that cannot be used until someone signs in.
  if (row.status === 'needs_auth') return { id, label: `${row.title} (${copy.needsAuthStatus})`, onSelect: props.onManage };
  return row.status === 'offline' || row.status === 'error' ? brokenRow(row, props) : undefined;
}

function switchRow(row: InstalledConnector, props: ConnectorsMenuItemProps): ConnectorsMenuRow[] {
  const { onToggle } = props;
  if (!onToggle) return [];
  const enabled = row.status !== 'disabled';
  return [{
    id: `connector-${row.id}`,
    label: row.title,
    checked: enabled,
    disabled: props.pendingIds?.has(row.id) ?? false,
    onSelect: () => onToggle(row.id, !enabled),
  }];
}

function connectionRows(props: ConnectorsMenuItemProps): ConnectorsMenuRow[] {
  return props.installed.flatMap((row) => {
    const status = statusRow(row, props);
    return status ? [status] : switchRow(row, props);
  });
}

function failureRows({ failure, errorText }: ConnectorsMenuItemProps): ConnectorsMenuRow[] {
  if (!failure) return [];
  return [{ id: 'failure', label: `${failureText(failure, errorText)} (${failure.code})`, disabled: true, onSelect: () => {} }];
}

/** "Connectors > Add connector, Manage connectors, one switch per added connector". */
export function connectorsMenuItem(props: ConnectorsMenuItemProps): ConnectorsMenuItem {
  const copy = resolveCopy(props.copy);
  return {
    id: 'connectors',
    label: copy.connectorsTabLabel,
    ...(props.icon === undefined ? {} : { icon: props.icon }),
    onSelect: () => props.onOpen?.(),
    submenu: [
      { id: 'add', label: copy.addConnectorAction, onSelect: props.onAdd },
      { id: 'manage', label: copy.manageConnectorsAction, onSelect: props.onManage },
      ...connectionRows(props),
      ...failureRows(props),
    ],
  };
}

export interface UseConnectorsMenuItemProps {
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy: ConnectorsCopy;
  readonly onAdd: () => void;
  readonly onManage: () => void;
  readonly icon?: ReactNode;
  /** App or area the installer calls are for; see `ConnectorScope`. */
  readonly scopeId?: string | undefined;
  readonly errorText?: ConnectorErrorText | undefined;
}

/** `connectorsMenuItem` bound to the installer port, re-reading the list when the submenu opens. */
export function useConnectorsMenuItem(
  props: UseConnectorsMenuItemProps,
  useInstaller: typeof useConnectorInstaller = useConnectorInstaller,
): ConnectorsMenuItem {
  const ports = useOptionalConnectorUiPorts();
  const port = props.installer ?? ports?.installer;
  const scoped = useMemo(() => port && withScope(port, props.scopeId), [port, props.scopeId]);
  const installer = useInstaller({ installer: scoped });
  return connectorsMenuItem({
    ...props,
    installed: installer.installed,
    pendingIds: installer.pendingIds,
    failure: installer.failure,
    onOpen: installer.refresh,
    onToggle: installer.setEnabled,
    onRetry: installer.check,
    checkingIds: installer.checkingIds,
  });
}

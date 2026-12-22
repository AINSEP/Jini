/**
 * @file A "Connectors" submenu for a chat composer's "+" menu. The returned item has the shape of
 * `@jini-ai/chat`'s `ComposerPlusItem`, declared here so this package does not depend on chat.
 */

import type { ReactNode } from 'react';
import type { ConnectorError } from '../core/errors.js';
import type { ConnectorInstaller, ConnectorsCopy, InstalledConnector } from '../ports/index.js';
import { resolveCopy } from './copy.js';
import { useConnectorInstaller } from './hooks.js';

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
  readonly failure?: ConnectorError | undefined;
  readonly icon?: ReactNode;
}

function switchRows({ installed, onToggle, pendingIds }: ConnectorsMenuItemProps): ConnectorsMenuRow[] {
  if (!onToggle) return [];
  return installed.map((row) => {
    const enabled = row.status !== 'disabled';
    return {
      id: `connector-${row.id}`,
      label: row.title,
      checked: enabled,
      disabled: pendingIds?.has(row.id) ?? false,
      onSelect: () => onToggle(row.id, !enabled),
    };
  });
}

function failureRows(failure: ConnectorError | undefined): ConnectorsMenuRow[] {
  if (!failure) return [];
  return [{ id: 'failure', label: `${failure.message} (${failure.code})`, disabled: true, onSelect: () => {} }];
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
      ...switchRows(props),
      ...failureRows(props.failure),
    ],
  };
}

export interface UseConnectorsMenuItemProps {
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy: ConnectorsCopy;
  readonly onAdd: () => void;
  readonly onManage: () => void;
  readonly icon?: ReactNode;
}

/** `connectorsMenuItem` bound to the installer port, re-reading the list when the submenu opens. */
export function useConnectorsMenuItem(
  props: UseConnectorsMenuItemProps,
  useInstaller: typeof useConnectorInstaller = useConnectorInstaller,
): ConnectorsMenuItem {
  const installer = useInstaller({ installer: props.installer });
  return connectorsMenuItem({
    ...props,
    installed: installer.installed,
    pendingIds: installer.pendingIds,
    failure: installer.failure,
    onOpen: installer.refresh,
    onToggle: installer.setEnabled,
  });
}

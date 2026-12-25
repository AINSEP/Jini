/** @file The dialog and switch the host supplies; `@jini-ai/ui-kit/react`'s own satisfy both. */

import type { ComponentType, ReactNode } from 'react';

export interface ConnectorsDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly closeLabel: string;
  readonly closeAsIcon?: boolean;
  readonly className: string;
  /** While true the dialog must refuse to close. */
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export interface ConnectorsSwitchProps {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  /** Attributes for the control itself. */
  readonly attrs: { readonly 'aria-label': string };
  readonly onCheckedChange: (change: { readonly checked: boolean }) => void;
}

export interface ConnectorsKit {
  readonly Dialog: ComponentType<ConnectorsDialogProps>;
  readonly Switch: ComponentType<ConnectorsSwitchProps>;
}

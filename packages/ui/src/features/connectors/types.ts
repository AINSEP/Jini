/** Generic OAuth-integration marketplace types; hosts own provider-specific wire shapes. */

export type ConnectorStatus = 'available' | 'connected' | 'error' | 'disabled';

export interface ConnectorToolSafety {
  sideEffect: string;
  reason?: string;
}

export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  safety: ConnectorToolSafety;
}

/** The connector's own auth binding — which auth provider backs it, if any. */
export interface ConnectorAuthBinding {
  provider: string;
}

export interface Connector {
  id: string;
  name: string;
  /** Display provider name (e.g. "Connector Provider", "Zapier"). */
  provider: string;
  category: string;
  description?: string;
  status: ConnectorStatus;
  accountLabel?: string;
  lastError?: string;
  auth?: ConnectorAuthBinding;
  tools: ConnectorTool[];
  toolCount?: number;
  toolsNextCursor?: string;
  toolsHasMore?: boolean;
  featuredToolNames?: string[];
  /** Host-resolved logo URL. Falls back to initials when absent. */
  logoUrl?: string;
}

export type ConnectorStatusEntry = Pick<Connector, 'status'> &
  Partial<Pick<Connector, 'accountLabel' | 'lastError'>>;

export type ConnectorStatusMap = Record<string, ConnectorStatusEntry>;

/** The result of an in-flight (or just-started) connect authorization. */
export interface ConnectorAuthResult {
  kind: 'redirect_required' | 'pending' | 'connected';
  redirectUrl?: string;
  expiresAt?: string;
}

export interface ConnectorActionResult {
  connector: Connector | null;
  auth?: ConnectorAuthResult;
  error?: string;
}

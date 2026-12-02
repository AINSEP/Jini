import type { ToolDescriptor } from '@jini-ai/core';

type Pad = Record<string, never>;
/** Include the host's existing admission fingerprint; an edited endpoint must never inherit metadata. */
export interface ConnectorMetadataKey { scopeId: string; connectorId: string; admissionRevision: string }
export interface ConnectorMetadataRecord { tools: readonly ToolDescriptor[]; verifiedAt: string }
export interface ConnectorMetadataPorts {
  store: {
    read(required: { key: ConnectorMetadataKey }, optional?: Pad): Promise<ConnectorMetadataRecord | null>;
    write(required: { key: ConnectorMetadataKey; record: ConnectorMetadataRecord }, optional?: Pad): Promise<void>;
  };
  now(required: Pad, optional?: Pad): string;
  /** Must check current identity/admission revision and an EXISTING read grant, not general access. */
  canRead(required: { key: ConnectorMetadataKey; toolId: string; principalId: string }, optional?: Pad): Promise<boolean>;
  /** Bind the existing selected-connector discovery/transport. Raw credentials stay inside it. */
  refresh(required: { key: ConnectorMetadataKey }, optional?: Pad): Promise<readonly ToolDescriptor[]>;
  /** Apply the host's credential redaction before any descriptor reaches durable storage. */
  sanitize(required: { descriptor: ToolDescriptor }, optional?: Pad): ToolDescriptor;
}
export interface ConnectorMetadataView {
  status: 'missing' | 'stale' | 'verified';
  tools: readonly ToolDescriptor[];
  verifiedAt: string | null;
}

function keyId({ key }: { key: ConnectorMetadataKey }, _optional: Pad = {}): string {
  return JSON.stringify([key.scopeId, key.connectorId, key.admissionRevision]);
}

function projectTools({ key, record, status }: {
  key: ConnectorMetadataKey; record: ConnectorMetadataRecord; status: 'verified' | 'stale';
}, _optional: Pad = {}): ToolDescriptor[] {
  return record.tools.map(tool => ({ ...structuredClone(tool), metadata: { ...structuredClone(tool.metadata),
    connector: { id: key.connectorId, status, verifiedAt: record.verifiedAt } } }));
}

/** Persistence is metadata only. No handler, credential, grant or executor is cached here.
 * On startup every persisted entry is stale until this instance verifies the selected connection.
 * O(t) descriptor cloning plus injected storage/discovery. Wire via prepareRun/catalogFor; invoke
 * through the existing owning executor, which must independently recheck current policy. */
export function createConnectorMetadata(ports: ConnectorMetadataPorts, _optional: Pad = {}) {
  const verified = new Map<string, string>();
  return {
    async describe({ key }: { key: ConnectorMetadataKey }, _options: Pad = {}): Promise<ConnectorMetadataView> {
      const record = await ports.store.read({ key });
      if (!record) return { status: 'missing', tools: [], verifiedAt: null };
      const status = verified.get(keyId({ key })) === record.verifiedAt ? 'verified' : 'stale';
      return { verifiedAt: record.verifiedAt, status, tools: projectTools({ key, record, status }) };
    },
    async refreshGrantedRead(
      args: { key: ConnectorMetadataKey; toolId: string; principalId: string }, _options: Pad = {},
    ): Promise<ToolDescriptor> {
      verified.delete(keyId({ key: args.key }));
      if (!await ports.canRead(args)) throw new Error('Connector read grant required.');
      const tools = await ports.refresh({ key: args.key });
      const selected = tools.find(tool => tool.id === args.toolId);
      if (selected?.readOnly !== true) throw new Error('Selected connector tool is not a verified read.');
      // Discovery can race a disconnect or grant revocation. Cached descriptors confer no authority.
      if (!await ports.canRead(args)) throw new Error('Connector read grant is no longer current.');
      const safe = tools.map(descriptor => ({ ...structuredClone(ports.sanitize({ descriptor })),
        id: descriptor.id, ...(descriptor.readOnly === undefined ? {} : { readOnly: descriptor.readOnly }) }));
      const record = { tools: safe, verifiedAt: ports.now({}) };
      await ports.store.write({ key: args.key, record });
      verified.set(keyId({ key: args.key }), record.verifiedAt);
      return projectTools({ key: args.key, record, status: 'verified' }).find(tool => tool.id === args.toolId)!;
    },
  };
}

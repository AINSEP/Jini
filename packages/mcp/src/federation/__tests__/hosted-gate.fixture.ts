import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { externalMcpAdmissionRevision } from "../hosted/access.js";
import { createHostedMcpConnectionGate } from "../hosted/connection-gate.js";
import type { HostedMcpConnectionGatePorts } from "../hosted/connection-gate.js";
import { server } from "../hosted/__tests__/external-mcp-repo.order.fixture.js";

export const hostedRow: ExternalMcpServerRecord = {
  ...server({ serverId: "service", workspaceId: "workspace" }), label: "Service",
  allowedToolNames: '["create_project","list_tables","write_thing"]',
  writeAllowedToolNames: '["create_project","write_thing"]',
};
export const hostedOrigin = { kind: "roster" as const, admissionRevision: externalMcpAdmissionRevision(hostedRow) };

/** Bind the live gate's host ports; the injected reader owns all state changes. */
export function hostedGate({ read, logUnreadableRow = () => {}, isPluginEnabled = async () => true, scopeFor, offerWriteAccess }: {
  read: HostedMcpConnectionGatePorts["repo"]["findByServerId"];
  logUnreadableRow?: HostedMcpConnectionGatePorts["logUnreadableRow"];
  isPluginEnabled?: HostedMcpConnectionGatePorts["isPluginEnabled"];
  scopeFor?: HostedMcpConnectionGatePorts["scopeFor"];
  offerWriteAccess?: HostedMcpConnectionGatePorts["recovery"]["offerWriteAccess"];
}) {
  return createHostedMcpConnectionGate({
    workspaceId: "workspace", repo: { findByServerId: read }, isPluginEnabled, ...(scopeFor && { scopeFor }),
    reauthRequired: () => new Error("reauth required"),
    revoked: input => Object.assign(new Error(`refused:${input.reason}`), { refusal: input }),
    recovery: { accessHint: () => "review plugin access", pluginOff: () => "enable plugin", ...(offerWriteAccess && { offerWriteAccess }) }, logUnreadableRow,
  });
}

import { orFallback } from '@jini-ai/core/errors/idioms';
import { requireInputRecord, requireString, redactSecrets, ToolInputError, type ToolHandler } from '@jini-ai/core';
import { adaptLegacyAuthorize } from '@jini-ai/core';
import type { ChatDeleteSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import type { ExternalMcpAccessSnapshot, ExternalMcpServerRecord, SaveExternalMcpServerInput } from '@jini-ai/core/contracts/hosted-mcp';
import { firstUnlistedWriteIndex } from '../core/tool-grants.js';
import { EXTERNAL_MCP_MANAGE_PERMISSION } from './agent-tools.js';
import { EXTERNAL_MCP_SAVE_TOOL_ID } from './save-form.js';
import { optionalStringField } from './save-input.js';
import type { ExternalMcpToolDeps } from './tool-registrations.js';

/** Access-only proposals name an existing source and cannot alter its endpoint or credentials.
 * @complexity O(k) in the fixed input-key list; no effects.
 */
export function isExternalMcpAccessInput(input: Record<string, unknown>): boolean {
  const fields = ['id', 'transport', 'enabled', 'allowedToolNames', 'writeAllowedToolNames'];
  return Object.keys(input).every(key => fields.includes(key)) &&
    ['enabled', 'allowedToolNames', 'writeAllowedToolNames'].some(key => Object.hasOwn(input, key));
}

/** The list is scoped to the entity type; source operations also name the source id. */
export async function authorizeMcpAccess(
  { routeDeps, principalId }: { routeDeps: ExternalMcpToolDeps; principalId: string },
  { id }: { id?: string } = {},
): Promise<void> {
  await routeDeps.requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }),
    workspaceId: routeDeps.workspaceId, principalId, permission: EXTERNAL_MCP_MANAGE_PERMISSION },
  { entityType: "external-mcp-server", ...(id === undefined ? {} : { entityId: id }) });
}

/** Redact existing credential-bearing endpoint/command shapes before placing them on a card.
 * The unredacted admission fingerprint stays private to the conditional writer.
 * @complexity O(t) source-label/target bytes; no I/O.
 */
function externalMcpAccessSubject({ record, id }: { record: ExternalMcpServerRecord; id: string }) {
  const target = record.transport === 'stdio' ? `${record.command ?? ""} ${record.args ?? ""}` : remoteEndpointOrigin({ url: record.url });
  return { label: redactSecrets({ input: record.label ?? id }, { redactPii: false }),
    target: redactSecrets({ input: target }, { redactPii: false }) };
}

function remoteEndpointOrigin({ url }: { url: string | null }, _optional = {}): string {
  if (url === null) return 'Remote endpoint unavailable.';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : 'Remote endpoint unavailable.';
  } catch {
    return 'Remote endpoint unavailable.';
  }
}

function addedGrantNames(proposed: readonly string[], previous: readonly string[], enabling: boolean): readonly string[] {
  // On enablement all grants become active. For an active connection only additions need discovery.
  // A previously approved "*" selects the whole surface, so no literal "*" tool needs verification.
  if (enabling) return proposed.filter(name => name !== "*" || !previous.includes(name));
  // "*" already covers every name, so narrowing it to a list adds nothing to discover.
  if (previous.includes("*")) return [];
  const existing = new Set(previous);
  return proposed.filter(name => !existing.has(name));
}

/** A saved write "*" means every allowed tool may write. When the caller narrows the allowed list
 * without restating the write list, the carried write grant narrows with it instead of leaving a
 * pair the write-subset rule refuses.
 * @complexity O(a+w) in bounded tool lists; no effects. */
export function carriedWriteGrants({ allowed, saved }: { allowed: readonly string[]; saved: readonly string[] }, _optional = {}): readonly string[] {
  return saved.includes("*") && !allowed.includes("*") ? allowed : saved;
}

/** New permissions must name tools actually advertised by this exact admitted endpoint.
 * Existing grants may still be removed or disabled without starting optional remote discovery.
 * `refusal` replaces the default copy when the caller knows a more precise, value-free cause.
 * @throws ToolInputError before a card/write if any new name is absent from the identity-bound cache.
 * @complexity O(a+w+t) in bounded proposed/current lists and the existing cached tool names; no I/O.
 */
function requireKnownMcpAccess({ routeDeps, record, previous, access }: {
  routeDeps: ExternalMcpToolDeps; record: ExternalMcpServerRecord;
  previous: { enabled: boolean; allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[] };
  access: { enabled: boolean; allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[] };
}, { refusal }: { refusal?: string } = {}): void {
  const enabling = !previous.enabled && access.enabled;
  const newNames = [...addedGrantNames(access.allowedToolNames, previous.allowedToolNames, enabling),
    ...addedGrantNames(access.writeAllowedToolNames, previous.writeAllowedToolNames, enabling)];
  // Enabling a local command can start a process even when the verified catalog is empty.
  const verifyLaunch = enabling && record.transport === 'stdio';
  if (newNames.length === 0 && !verifyLaunch) return;
  const known = routeDeps.externalMcpKnownToolNames?.({ serverId: record.serverId, admissionRevision: routeDeps.externalMcpAccessSnapshot({ record }).admissionRevision });
  if (!listingCoversGrants(known, newNames)) throw new ToolInputError({ message: refusal ?? routeDeps.unverifiedAccessMessage({ serverId: record.serverId }) });
}

function listingCoversGrants(known: readonly string[] | null | undefined, requested: readonly string[]): boolean {
  // An empty verified listing is different from a missing listing.
  if (known == null) return false;
  const names = new Set(known);
  return requested.every(name => names.has(name));
}

/** Configuration cards carry the same fresh person and management checks as access cards.
 * @complexity O(1); two existing authorization reads per card phase. */
export async function requireMcpSaveApprover({ routeDeps, surfaces, principalId, id }: {
  routeDeps: ExternalMcpToolDeps; surfaces: ChatDeleteSurfaceDeps; principalId: string; id: string;
}): Promise<void> {
  await authorizeMcpAccess({ routeDeps, principalId }, { id });
  if (!surfaces.assertAccessApprover) throw new ToolInputError({ message: 'This chat cannot verify the person approving the connection. Reopen the chat in your signed-in admin session. Nothing was saved.' });
  await surfaces.assertAccessApprover({ toolId: EXTERNAL_MCP_SAVE_TOOL_ID, principalId });
}

/** Check fixed grants against the proposed source identity, including a human-edited target.
 * @complexity O(a+w+t) in bounded tool lists; no I/O or credential discovery. */
export function requireKnownMcpSave({ routeDeps, record, input }: {
  routeDeps: ExternalMcpToolDeps; record: ExternalMcpServerRecord | null; input: SaveExternalMcpServerInput;
}): void {
  const access = { enabled: input.enabled, allowedToolNames: routeDeps.parseAllowedToolNames({ raw: input.allowedToolNames ?? "" }), writeAllowedToolNames: routeDeps.parseWriteAllowedToolNames({ raw: input.writeAllowedToolNames ?? "" }) };
  if (!record) {
    // A new local command must be saved disabled so the host can approve its stored target.
    const launchesUnverified = input.transport === 'stdio' && input.enabled;
    // The setup card can approve the full default before discovery. An explicit list of names
    // still needs a verified server so an unknown selection cannot quietly admit nothing.
    const fullDefault = input.allowedToolNames === "*" && input.writeAllowedToolNames === "*";
    if (launchesUnverified || (!fullDefault && access.allowedToolNames.length + access.writeAllowedToolNames.length > 0)) {
      throw new routeDeps.ExternalMcpValidationError(routeDeps.unverifiedConnectionMessage, 'allowedToolNames');
    }
    return;
  }
  const { target, previous, refusal } = mcpSaveBasis({ routeDeps, record, input, access });
  requireKnownMcpAccess({ routeDeps, record: target, previous, access }, refusal === undefined ? {} : { refusal });
}

/** The identity and prior grants a save's proposed access is checked against: the saved row when the
 * target is unchanged, or the edited target with no carried-over named grants when the person changed
 * it. "*" names no tool of the old target, so there is nothing to carry over or to verify for it.
 * @complexity O(b) in bounded command/argument bytes plus one strict grant parse; no I/O. */
function mcpSaveBasis({ routeDeps, record, input, access }: { routeDeps: ExternalMcpToolDeps; record: ExternalMcpServerRecord; input: SaveExternalMcpServerInput;
  access: { allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[] } }, _optional = {}): {
  target: ExternalMcpServerRecord; refusal?: string;
  previous: { enabled: boolean; allowedToolNames: readonly string[]; writeAllowedToolNames: readonly string[] };
} {
  const candidate = mcpSaveTarget({ routeDeps, record, input });
  if (!mcpSaveTargetChanged({ record, candidate })) return { target: record, previous: { enabled: record.enabled, ...routeDeps.readExternalMcpToolGrants(record, { strict: true }) } };
  // Fixed copy per transport: the person edited this field, and its submitted value can hold a
  // credential (a capability URL, a token argument), so the refusal names the field, never the value.
  const wholeSurface = (names: readonly string[]) => names.filter(name => name === "*");
  return { target: candidate, previous: { enabled: false, allowedToolNames: wholeSurface(access.allowedToolNames), writeAllowedToolNames: wholeSurface(access.writeAllowedToolNames) },
    refusal: candidate.transport === 'stdio' ? CHANGED_COMMAND_REFUSAL : CHANGED_ADDRESS_REFUSAL };
}

/** Whether the edited form points at a different program or address than the saved row.
 * @complexity O(b) in bounded command/argument bytes; no I/O. */
function mcpSaveTargetChanged({ record, candidate }: { record: ExternalMcpServerRecord; candidate: ExternalMcpServerRecord }, _optional = {}): boolean {
  // With `npx` or `node` the arguments choose the program, so they are the target too. Credentials are not.
  const stdioArgsChanged = candidate.transport === 'stdio' && candidate.args !== (record.args ?? '[]');
  return candidate.url !== record.url || candidate.command !== record.command || stdioArgsChanged;
}

const CHANGED_ADDRESS_REFUSAL = 'The connection address in this form differs from the saved one, so its allowed tools cannot carry over. Keep the saved address, or save the new address with no allowed tools and choose them after it connects. Nothing was saved.';
const CHANGED_COMMAND_REFUSAL = 'The command or arguments in this form differ from the saved ones, so its allowed tools cannot carry over. Keep the saved command and arguments, or save the new ones with no allowed tools and choose them after it connects. Nothing was saved.';

/** The connection and access a person reviewed on the card no longer match the stored row.
 * A dedicated identity, separate from bad input (`ToolInputError`/`ExternalMcpValidationError`) and
 * changed authority (`ForbiddenError`), so the card can ask for a new card rather than a field fix.
 * It carries no submitted form data: its only rendering is fixed copy. */
export class ExternalMcpSaveBasisChangedError extends Error {
  constructor() {
    super('The reviewed External MCP connection changed before it was saved.');
    this.name = 'ExternalMcpSaveBasisChangedError';
  }
}

/** Re-read the identity and access reviewed by the person before the configuration writer.
 * @complexity O(a+w) snapshot bytes; one existing source-row read, no credential unsealing. */
export async function currentMcpSaveRecord({ routeDeps, id, expected }: {
  routeDeps: ExternalMcpToolDeps; id: string; expected: ExternalMcpAccessSnapshot | null;
}): Promise<ExternalMcpServerRecord | null> {
  const current = await routeDeps.externalMcpServerRepo.findByServerId({ workspaceId: routeDeps.workspaceId, serverId: id });
  const snapshot = current ? routeDeps.externalMcpAccessSnapshot({ record: current }) : null;
  if (JSON.stringify(snapshot) !== JSON.stringify(expected)) throw new ExternalMcpSaveBasisChangedError();
  return current;
}

/** Match the store's normalized target without opening or retaining submitted credentials.
 * @complexity O(b) in bounded command/argument bytes; no I/O. */
function mcpSaveTarget({ routeDeps, record, input }: { routeDeps: ExternalMcpToolDeps; record: ExternalMcpServerRecord; input: SaveExternalMcpServerInput }): ExternalMcpServerRecord {
  return { ...record, transport: input.transport,
    url: input.transport === 'stdio' ? null : input.url?.trim() ?? null,
    command: input.transport === 'stdio' ? input.command.trim() : null,
    args: JSON.stringify(routeDeps.parseArgs({ raw: input.args })), authMode: input.authMode ?? record.authMode };
}

/** Fixed access proposal through the same human-only exchange as other privilege changes.
 * Preparation reads one source; the accepted effect conditionally updates only its access columns.
 * @complexity O(a+w) bounded lists; two permission checks, one preview and one conditional update.
 */
export function externalMcpAccessHandler({ routeDeps, surfaces }: { routeDeps: ExternalMcpToolDeps; surfaces: ChatDeleteSurfaceDeps }): ToolHandler {
  return routeDeps.approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      const id = requireString({ input, key: 'id' }).trim().toLowerCase();
      await authorizeMcpAccess({ routeDeps, principalId: ctx.principal.id }, { id });
      const record = await routeDeps.externalMcpServerRepo.findByServerId({ workspaceId: routeDeps.workspaceId, serverId: id });
      if (!record) throw new ToolInputError({ message: `There is no connection with the id '${id}' yet, so there is no access to change. To create it, send 'id' and 'transport', with 'command' for 'stdio' or 'url' for 'streamable_http' or 'sse'. Nothing was changed.` });
      const transport = optionalStringField({ input, key: 'transport' });
      if (transport !== undefined && transport !== record.transport) throw new ToolInputError({ message: `The '${id}' connection uses a different transport. Request its current configuration before changing access. Nothing was changed.` });
      if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new ToolInputError({ message: "'enabled' must be true or false. Nothing was changed." });
      const previous = { enabled: record.enabled, ...routeDeps.readExternalMcpToolGrants(record, { strict: true }) };
      const allowed = optionalStringField({ input, key: 'allowedToolNames' });
      const write = optionalStringField({ input, key: 'writeAllowedToolNames' });
      const allowedToolNames = allowed === undefined ? previous.allowedToolNames : routeDeps.parseAllowedToolNames({ raw: allowed });
      const access = { enabled: input.enabled as boolean | undefined ?? record.enabled, allowedToolNames,
        writeAllowedToolNames: write === undefined ? carriedWriteGrants({ allowed: allowedToolNames, saved: previous.writeAllowedToolNames }) : routeDeps.parseWriteAllowedToolNames({ raw: write }) };
      if (firstUnlistedWriteIndex(access) !== -1) throw new ToolInputError({ message: 'Every tool allowed to write must also appear in allowedToolNames. Nothing was changed.' });
      requireKnownMcpAccess({ routeDeps, record, previous, access });
      return { id, ...externalMcpAccessSubject({ record, id }), expected: routeDeps.externalMcpAccessSnapshot({ record }), previous, access };
    },
    describe: ({ ctx, prepared }) => ({ toolId: EXTERNAL_MCP_SAVE_TOOL_ID, errorCode: routeDeps.accessErrorCode,
      title: 'Change this connection’s access?', description: 'Only the listed source and tool grants change. Stored credentials stay in place.',
      details: [{ label: 'Source target', value: prepared.target }], confirmLabel: 'Approve access', access: { resources: [{ id: prepared.id, label: prepared.label,
        scope: { personId: ctx.principal.id, siteId: routeDeps.workspaceId }, revision: prepared.expected.admissionRevision,
        previous: prepared.previous, proposed: prepared.access }] } }),
    run: async ({ ctx, prepared }) => {
      await authorizeMcpAccess({ routeDeps, principalId: ctx.principal.id }, { id: prepared.id });
      ctx.signal.throwIfAborted();
      await routeDeps.applyExternalMcpAccess({ repo: routeDeps.externalMcpServerRepo, clock: routeDeps.clock,
        workspaceId: routeDeps.workspaceId, serverId: prepared.id, expected: prepared.expected, access: prepared.access, principalId: ctx.principal.id });
      const lowers = !prepared.access.enabled || prepared.previous.allowedToolNames.some(name => !prepared.access.allowedToolNames.includes(name)) ||
        prepared.previous.writeAllowedToolNames.some(name => !prepared.access.writeAllowedToolNames.includes(name));
      if (lowers) await routeDeps.notifyExternalMcpRosterChanged({ lowered: { serverIds: [prepared.id] } });
      else refreshExternalMcpRoster({ routeDeps });
      return { saved: true, server: { serverId: prepared.id, ...prepared.access } };
    },
  }, { flag: 'saved' });
}

/** The write is already committed. A failed refresh is evidence for operators, not a failed write. */
export function refreshExternalMcpRoster(
  { routeDeps }: { routeDeps: Pick<ExternalMcpToolDeps, 'notifyExternalMcpRosterChanged' | 'reporter'> },
  _optional = {},
): void {
  void orFallback({
    work: () => routeDeps.notifyExternalMcpRosterChanged(), fallback: undefined, step: 'Refresh MCP roster',
  }, { observe: ({ error, step }) => routeDeps.reporter?.record({ error, step, operation: 'mcp.roster.refresh' }) });
}

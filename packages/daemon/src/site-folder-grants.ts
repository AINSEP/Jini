import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ToolInputError, type ToolExecutionContext, type ToolExecutionOptions, type ToolRegistration } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { HumanConfirmSpec } from '@jini-ai/core/contracts/site/human-confirm';
import type { AgentRuntimePort } from './ports/agent-runtime.js';
import type { HumanConfirmOutcome } from './surface-exchanges/human-confirm.js';

export interface SiteFolderGrantHost {
  /** Host-owned storage and authenticated site binding. Never derive these from tool arguments. */
  db: DatabaseSync;
  ownerId: string;
  filesystemRoot: string;
  ownsRun(input: { runId: string }): boolean | Promise<boolean>;
  filesystem: Pick<AgentRuntimePort['filesystem'], 'validateReadOnlyExtraDirs'>;
  /** Receives filesystem failures when rechecking a stored directory. */
  onFolderCheckFailure?(failure: { error: unknown; step: string }): void;
  /** Bind the existing requireHumanConfirm to the host's signed-in surface exchange. */
  confirm(input: { ctx: ToolExecutionContext; spec: HumanConfirmSpec }, options: ToolExecutionOptions): Promise<HumanConfirmOutcome>;
}

function identify(path: string) {
  if (!isAbsolute(path)) throw new ToolInputError({ message: 'Name an absolute folder.' });
  const folder = realpathSync.native(path);
  const stat = statSync(folder, { bigint: true });
  if (!stat.isDirectory()) throw new ToolInputError({ message: 'Choose a directory.' });
  return { folder, identity: `${stat.dev}/${stat.ino}` };
}

function requested(input: unknown): string {
  if (!input || typeof input !== 'object' || !('folder' in input) || typeof input.folder !== 'string') {
    throw new ToolInputError({ message: 'Name one folder.' });
  }
  return input.folder;
}

function folderIdentityCheck(host: SiteFolderGrantHost) {
  return function sameFolder(folder: string, identity: string): boolean {
    // A removed or inaccessible directory cannot be used. Keep it removable in owner settings.
    return orFallbackSync({ step: 'Check a granted folder', fallback: false, work: () => {
      const current = identify(folder);
      return current.folder === folder && current.identity === identity;
    } }, { observe: failure => host.onFolderCheckFailure?.(failure) });
  };
}

/** Bind once per owner and site. Mount only tools in the assistant registry. Keep add/remove in
 * authenticated owner controls and pass readFolderGrants to the executor for every new launch. */
export function createSiteFolderGrants(host: SiteFolderGrantHost) {
  const { db, ownerId } = host;
  const sameFolder = folderIdentityCheck(host);
  const site = identify(host.filesystemRoot);
  db.exec('CREATE TABLE IF NOT EXISTS site_read_folders (owner TEXT, site TEXT, folder TEXT, identity TEXT, PRIMARY KEY(owner,site,folder))');
  const list = () => db.prepare('SELECT folder, identity FROM site_read_folders WHERE owner=? AND site=? ORDER BY folder')
    .all(ownerId, site.folder) as { folder: string; identity: string }[];
  const active = () => list().filter(row => sameFolder(row.folder, row.identity)).map(row => row.folder);
  function checked(path: string) {
    const entry = identify(path);
    host.filesystem.validateReadOnlyExtraDirs({ filesystemRoot: site.folder, dirs: [entry.folder] });
    return entry;
  }
  function save({ folder, identity }: ReturnType<typeof identify>) {
    if (!sameFolder(site.folder, site.identity) || !sameFolder(folder, identity)) {
      throw new ToolInputError({ message: 'The folder changed. Select it again.' });
    }
    db.prepare('INSERT INTO site_read_folders VALUES (?,?,?,?) ON CONFLICT(owner,site,folder) DO UPDATE SET identity=excluded.identity')
      .run(ownerId, site.folder, folder, identity);
    return { folder, readOnly: true };
  }
  async function authorized(ctx: ToolExecutionContext) {
    return ctx.principal.id === ownerId && await host.ownsRun({ runId: ctx.run.id }) && sameFolder(site.folder, site.identity);
  }
  const policy: ToolRegistration['policy'] = { authorize: ({ principal }) => principal.id === ownerId ? 'allow' : 'deny' };
  const tools: ToolRegistration[] = [{
    descriptor: { id: 'list_read_folders', purpose: 'List the extra folders the owner granted this site for reading only.',
      description: `List the active read-only folder grants for this owner and site.
Use when: Check which extra folders are already allowed before asking for another.
Don't use when: You need file contents, a new grant or a list of every stored selection.
Arguments: Pass an empty object.
Returns: folders contains the granted paths in path order. readOnly is true. Missing, inaccessible or replaced directories are omitted.
Side effects: None. Reads stored grants and checks directory identities.
Fails when: The caller or run does not belong to the owner, the site directory changed or the grant store cannot be read.`,
      readOnly: true, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    policy,
    async handler(ctx) {
      if (!await authorized(ctx)) throw new ToolInputError({ message: 'This run does not belong to the site owner.' });
      return { folders: active(), readOnly: true };
    },
  }, {
    descriptor: { id: 'request_read_folder', purpose: 'Ask the owner to allow this site to read one folder on future launches. Only the owner can allow it.',
      description: `Request read-only access to one extra folder for future folder-limited runs of this site.
Use when: The site needs to read a specific directory and the owner is present to decide.
Don't use when: You need to write files, change the current run or list existing grants.
Arguments: folder is the absolute path of an existing directory.
Returns: On approval, granted and readOnly are true and folder is the resolved path. The handler returns granted false for unattended or unauthorized runs or without a confirmed human answer.
Side effects: Asks the owner for confirmation. Only the owner can allow a folder. Approval saves or refreshes the grant until removed.
Fails when: The caller is denied, the path is invalid or disallowed, the directory changes before saving, the request is aborted or confirmation or storage fails.`,
      inputSchema: { type: 'object', required: ['folder'], properties: { folder: { type: 'string' } }, additionalProperties: false } },
    policy,
    async handler(ctx, options = {}) {
      if (ctx.run.unattended || !await authorized(ctx)) return { granted: false };
      ctx.signal.throwIfAborted();
      const entry = checked(requested(ctx.input));
      const answer = await host.confirm({ ctx, spec: {
        toolId: 'request_read_folder', errorCode: 'FOLDER_READ', humanOnly: true, keepHostCopy: true,
        title: 'Allow this site to read this folder?', confirmLabel: 'Allow reading', cancelLabel: 'Cancel',
        description: 'Future folder-limited runs can read files here until you remove this grant. This grants no write access.',
        details: [{ label: 'Site', value: site.folder }, { label: 'Folder', value: entry.folder }],
      } }, options);
      if (!answer.confirmed || answer.respondedBy !== 'human' || !await authorized(ctx)) return { granted: false };
      ctx.signal.throwIfAborted();
      return { granted: true, ...save(entry) };
    },
  }];
  return {
    tools,
    add: ({ folder }: { folder: string }) => save(checked(folder)),
    list: () => list().map(row => row.folder),
    remove: ({ folder }: { folder: string }) => {
      const key = list().some(row => row.folder === folder) ? folder : identify(folder).folder;
      return db.prepare('DELETE FROM site_read_folders WHERE owner=? AND site=? AND folder=?').run(ownerId, site.folder, key).changes === 1;
    },
    async readFolderGrants({ runId, filesystemRoot }: { runId: string; filesystemRoot: string }) {
      if (!await host.ownsRun({ runId }) || realpathSync.native(filesystemRoot) !== site.folder) return [];
      return sameFolder(site.folder, site.identity) ? active() : [];
    },
  };
}

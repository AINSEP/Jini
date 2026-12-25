import { homedir } from 'node:os';
import { join } from 'node:path';
import { promises as fs } from 'node:fs';
import type { AtomicFileWriterPort, FileLockPort } from '@jini-ai/core/contracts/runtime';
import { getRecord } from '../../json-event-stream-shared.js';

/** Read the current settings text; a missing file is undefined, every other failure rejects. */
async function readSettingsText(settingsPath: string): Promise<string | undefined> {
  try { return await fs.readFile(settingsPath, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** Parse and validate the settings shape; anything unexpected rejects rather than widening permissions. */
function parseSettings(raw: string | undefined): { settings: Record<string, unknown>; permissions: Record<string, unknown>; allow: unknown[] } {
  const settings = getRecord({ value: raw === undefined ? {} : JSON.parse(raw) });
  if (!settings) throw new Error('Antigravity settings must be an object');
  const permissions = getRecord({ value: settings.permissions === undefined ? {} : settings.permissions });
  if (!permissions || (permissions.allow !== undefined && !Array.isArray(permissions.allow))) {
    throw new Error('Antigravity permissions.allow must be an array');
  }
  return { settings, permissions, allow: permissions.allow ?? [] };
}

/** The allow list holding exactly one copy of rule (first occurrence kept, order otherwise
 * unchanged), or null when it already holds exactly one and nothing needs writing. */
function grantedAllowList(allow: readonly unknown[], rule: string): unknown[] | null {
  const first = allow.indexOf(rule);
  if (first < 0) return [...allow, rule];
  const deduped = allow.filter((entry, index) => entry !== rule || index === first);
  return deduped.length === allow.length ? null : deduped;
}

/**
 * Persist one server's MCP grant for agy, which has no run-scoped settings override.
 * Holds the host's lock and writes through the host's atomic writer, which also keeps the first
 * existing file as a backup (lock, then backup, then write; the lock is released on every path).
 * Invalid settings and I/O failures reject before spawn rather than widening permissions.
 * @complexity O(settings bytes), including the allow-list scan; bounded by the settings file.
 */
export async function ensureAntigravityMcpPermission(
  { settingsPath, serverName, fileLock, writer }: { settingsPath: string; serverName: string; fileLock: FileLockPort; writer: AtomicFileWriterPort },
  _options: Record<string, never> = {},
): Promise<void> {
  if (!/^[\w.-]+$/.test(serverName)) throw new Error('Invalid MCP server name');
  const rule = `mcp(${serverName}/*)`;
  await fileLock.withFileLock({ lockPath: `${settingsPath}.jini-lock`, run: async () => {
    const raw = await readSettingsText(settingsPath);
    const { settings, permissions, allow } = parseSettings(raw);
    const nextAllow = grantedAllowList(allow, rule);
    if (nextAllow === null) return;
    if (raw !== undefined) await writer.backupOriginalOnce({ filePath: settingsPath });
    await writer.writeText({ filePath: settingsPath, content: `${JSON.stringify({
      ...settings, permissions: { ...permissions, allow: nextAllow },
    }, null, 2)}\n` }, { refuseSymlink: true });
  } }, { createParent: true, timeoutMs: 5000 });
}

/** Prepare this CLI's persistent MCP permission before an env-passthrough launch.
 * The same goes for an `acp-merge` launch: the server travels with the ACP session, the rule does not. */
export async function prepareAntigravityBridge(
  { delivery, serverName, fileLock, writer }: { delivery: { readonly kind: string } | null; serverName: string; fileLock: FileLockPort; writer: AtomicFileWriterPort },
  { ensurePermission }: { ensurePermission: typeof ensureAntigravityMcpPermission },
): Promise<void> {
  if (delivery?.kind !== 'acp-merge' && delivery?.kind !== 'env-passthrough') return;
  await ensurePermission({ settingsPath: join(homedir(), '.gemini', 'antigravity-cli', 'settings.json'), serverName, fileLock, writer });
}

import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { digest, type LiveChatIdentity } from './identity.js';
import type { PeerInboxMessage, PeerTurnRecord, PeerTurnStore } from './ports.js';

/** Borrow either a host SQLite driver or a built-in Node connection. */
interface Connection {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...values: (string | number)[]): unknown;
    all(...values: (string | number)[]): unknown[];
  };
}

/** One row per peer message. The native answer updates the initial receipt. */
export function createSqlitePeerTurnStore({ db }: { db: Connection }) {
  db.exec(`CREATE TABLE IF NOT EXISTS jini_peer_turns (
    address TEXT NOT NULL, plane TEXT NOT NULL, message TEXT NOT NULL, payload TEXT NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(address, plane, message))`);
  const save = db.prepare(`INSERT INTO jini_peer_turns(address, plane, message, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(address, plane, message) DO UPDATE SET payload=excluded.payload WHERE excluded.plane='native'`);
  // Keep the newest 1024 exchanges across the database, evicting completed history first.
  const prune = db.prepare(`DELETE FROM jini_peer_turns WHERE rowid IN (
    SELECT rowid FROM jini_peer_turns ORDER BY (plane='mailbox' AND delivered=0) DESC, rowid DESC LIMIT -1 OFFSET 1024)`);
  const remove = db.prepare(`DELETE FROM jini_peer_turns WHERE json_extract(payload, '$.chat.workspaceId')=?
    AND json_extract(payload, '$.chat.principalId')=? AND json_extract(payload, '$.chat.chatId')=?`);
  const pending = db.prepare(`SELECT payload FROM jini_peer_turns WHERE address=? AND plane='mailbox'
    AND delivered=0 ORDER BY rowid LIMIT 32`);
  const mark = db.prepare("UPDATE jini_peer_turns SET delivered=1 WHERE address=? AND plane='mailbox' AND message=?");
  return {
    record(record: PeerTurnRecord) {
      save.run(record.address, record.plane, record.messageId, JSON.stringify(record));
      prune.run();
    },
    remove({ workspaceId, principalId, chatId }: PeerTurnRecord['chat']) {
      remove.run(workspaceId, principalId, chatId);
    },
    pending({ address }: { address: string }): PeerInboxMessage[] {
      return pending.all(address).map(row => {
        const record: PeerTurnRecord = JSON.parse((row as { payload: string }).payload);
        return { id: record.messageId, sender: record.sender, text: record.text, recipient: address,
          hops: record.hops ?? 4, automatic: record.automatic ?? true };
      });
    },
    delivered({ address, ids }: { address: string; ids: string[] }) {
      for (const id of ids) mark.run(address, id);
    },
  };
}

/** Standalone hosts have no shared database handle. Open only for mail, never for ordinary jobs. */
export function applicationPeerTurns({ workDir }: { workDir: string }): PeerTurnStore & { close(): void } {
  const directory = join(homedir(), '.jini', 'live-chats');
  const file = join(directory, digest(workDir) + '.sqlite');
  let cached: { store: ReturnType<typeof createSqlitePeerTurnStore>; close(): void } | undefined;
  function open() {
    if (cached) return cached.store;
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || (process.getuid && (dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0))) {
      throw new Error('Live chat storage requires a private directory.');
    }
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(file);
    try {
      cached = { store: createSqlitePeerTurnStore({ db }), close: () => db.close() };
      return cached.store;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  return {
    record: record => open().record(record),
    pending: input => cached || existsSync(file) ? open().pending(input) : [],
    delivered: input => open().delivered(input),
    remove: chat => { if (cached || existsSync(file)) open().remove(chat); },
    close: () => { cached?.close(); cached = undefined; },
  };
}

type SettingKey = Pick<LiveChatIdentity, 'workspaceId' | 'principalId'> & { chatId?: string };
function key({ workspaceId, principalId, chatId }: SettingKey) {
  return JSON.stringify([workspaceId, principalId, chatId]);
}

/** Nullable chat and person overrides. The caller owns the database and authorization. */
export function createLiveChatSettingsStore({ db }: { db: Connection }) {
  db.exec('CREATE TABLE IF NOT EXISTS jini_live_chat_settings (scope TEXT PRIMARY KEY, enabled INTEGER NOT NULL)');
  return {
    get(input: SettingKey): boolean | undefined {
      const [row] = db.prepare('SELECT enabled FROM jini_live_chat_settings WHERE scope=?').all(key(input));
      return row ? Boolean((row as { enabled: number }).enabled) : undefined;
    },
    set(input: SettingKey & { value: boolean | null }) {
      if (input.value === null) db.prepare('DELETE FROM jini_live_chat_settings WHERE scope=?').run(key(input));
      else db.prepare('INSERT OR REPLACE INTO jini_live_chat_settings(scope, enabled) VALUES (?, ?)').run(key(input), Number(input.value));
    },
  };
}

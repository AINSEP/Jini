import { daemonConversationsV1 } from './0001_daemon_conversations.js';
import { SQLITE_CONVERSATION_MIGRATION_CHECKSUMS } from './checksums.js';

export const SQLITE_CONVERSATION_LEDGER_TABLE = 'jini_daemon_conversation_migrations';
/** Pass these steps to the host's TS migration runner with this history's ledger table. */
export const SQLITE_CONVERSATION_MIGRATIONS = [daemonConversationsV1({
  checksum: SQLITE_CONVERSATION_MIGRATION_CHECKSUMS['0001_daemon_conversations'],
})];

/**
 * The Postgres migration behind a cheap `messagesVersion`: a per-conversation counter that the
 * database bumps in the writing transaction, so every write path counts, the host's own included.
 * Hosts own their schema: run these statements, in order, in one numbered migration. Each is safe to
 * repeat and keeps existing chats. Without them `messagesVersion` still works, reading every
 * message's row version.
 */
export const CHAT_MESSAGES_VERSION_STATEMENTS: readonly string[] = [
  `ALTER TABLE ai_chats ADD COLUMN IF NOT EXISTS messages_version BIGINT NOT NULL DEFAULT 0`,
  // The function reaches ai_chats through the message table's own schema, not the caller's search_path.
  `CREATE OR REPLACE FUNCTION ai_chat_bump_messages_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('UPDATE %I.ai_chats SET messages_version = messages_version + 1 WHERE id = $1', TG_TABLE_SCHEMA)
    USING CASE WHEN TG_OP = 'DELETE' THEN OLD.conversation_id ELSE NEW.conversation_id END;
  RETURN NULL;
END $$`,
  `DROP TRIGGER IF EXISTS ai_chat_messages_version ON ai_chat_messages`,
  `CREATE TRIGGER ai_chat_messages_version AFTER INSERT OR UPDATE OR DELETE ON ai_chat_messages
  FOR EACH ROW EXECUTE FUNCTION ai_chat_bump_messages_version()`,
];

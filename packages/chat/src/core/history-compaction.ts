/**
 * @module history-compaction
 *
 * The user-facing explanation of chat history compaction, shared by the store option
 * (`createChatMaintenanceForKernel`'s `historyCompaction`) and the settings dialog's switch, so the
 * warning a host shows matches what the option does. Plain text with no DOM or store imports, so
 * any layer can show it.
 */

/**
 * Help text for the history compaction setting: what compaction does and what turning it off
 * costs. Hosts show it beside their own switch; `ChatSettingsDialog` shows it in the switch's
 * info tip.
 */
export const HISTORY_COMPACTION_INFO =
  'Compaction rewrites finished chats into a smaller saved form: it drops repeated copies of screenshot ' +
  'data from runtime logs and shortens very large tool inputs, leaving a note with the original size. ' +
  'Tool results and images stay whole, and a chat that is still running is never touched. ' +
  "Turning this off makes the app's memory and database grow substantially on long, screenshot-heavy chats.";

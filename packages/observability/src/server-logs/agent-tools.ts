import { MAX_CONTAINS_LENGTH, MAX_ID_LENGTH, MAX_SERVER_LOG_LIMIT, SERVER_LOG_LEVELS } from "./read-server-logs.js";

/** Catalog for the read-only server-log diagnostic (gap A-04). */
export const serverLogsAgentToolCatalog = [{
  name: "system_read_server_logs",
  purpose: "Read recent server and daemon log lines with optional severity, time, text, id, and count filters.",
  description: `Reads this site's recent server and assistant daemon log lines (source "server" or "daemon"), including errors, warnings, and unhandled rejections kept across restarts.
Use when: The user asks what went wrong, wants to inspect recent server errors or warnings, or needs to diagnose why a server action failed.
Don't use when: You want to check that errors are saved and masked (use observability_run_self_test instead) or inspect a live rendered web page or screenshot (use web_screenshot_page instead).
Arguments: All fields are optional: level (minimum severity: debug, info, warn, error; warn returns warnings and errors), sinceIso and untilIso (ISO-8601 date-time bounds), contains (case-insensitive text, at most 200 characters), errorId (lines carrying or naming that error id), runId and traceId (lines carrying that id), and limit (1-500, default 100).
Returns: { entries: [{ seq, at, level, source, message, errorId?, runId?, traceId? }], matched, buffered, truncated, capturing } where entries are the newest matching lines ordered oldest first, secrets are redacted, seq restarts at 1 after a restart, and capturing: false means logging is not active (an empty list does not prove there were no errors).
Side effects: None; read-only.
Fails when: Input is not an object or any filter is invalid (ToolInputError from ServerLogFilterError), or the caller lacks system.read permission (SERVER_LOGS_FORBIDDEN).
Keywords: server logs, error logs, backend errors. Example requests: "check the server logs for recent errors", "why did my site fail just now?"`,
  sideEffects: "none" as const,
  authorization: { permission: "system.read" },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      level: { type: "string", enum: [...SERVER_LOG_LEVELS] },
      sinceIso: { type: "string", format: "date-time" },
      untilIso: { type: "string", format: "date-time" },
      contains: { type: "string", maxLength: MAX_CONTAINS_LENGTH },
      errorId: { type: "string", maxLength: MAX_ID_LENGTH },
      runId: { type: "string", maxLength: MAX_ID_LENGTH },
      traceId: { type: "string", maxLength: MAX_ID_LENGTH },
      limit: { type: "integer", minimum: 1, maximum: MAX_SERVER_LOG_LIMIT, clamp: true },
    },
  },
}];

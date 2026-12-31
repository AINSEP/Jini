/** Apart from the other speech contracts so that both of them can name it without importing each other. */

/** Successful recognition of silence returns empty text, never null; elapsedMs supports latency logs. */
export interface TranscriptionResult { text: string; elapsedMs: number }

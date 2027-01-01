export type JsonObject = Record<string, unknown>;
export type StreamEvent = Record<string, unknown>;
export type StreamEventHandler = (event: StreamEvent) => void;

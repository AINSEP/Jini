import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";

export interface SpeechIpcErrorOptions {
  reporter?: Pick<ErrorReporter, "record"> | undefined;
}

// Keep Error's default name in the rejection text that Electron sends to the renderer.
class SpeechIpcInvokeError extends Error {}

/** Run trusted recognition only after the caller has validated sender and input. */
export async function runSpeechIpc<T>(
  { work, step, message }: { work: () => Promise<T>; step: string; message: string },
  { reporter }: SpeechIpcErrorOptions = {},
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new SpeechIpcInvokeError(recordFailureCopy({ error, step, message, operation: "desktop.ipc.invoke" }, { reporter }));
  }
}

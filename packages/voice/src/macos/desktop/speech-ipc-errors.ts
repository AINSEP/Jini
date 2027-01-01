import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { voiceCaptureFailureCode } from "../../core/voice-capture-failures.js";
import { speechFailureCopy } from "../../core/speech-failure.js";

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
    // A known reason gets its own sentence; `message` is for failures nobody has named.
    const reason = speechFailureCopy(error);
    const copy = reason ?? message;
    const failure = new SpeechIpcInvokeError(recordFailureCopy({ error, step, message: copy, operation: "desktop.ipc.invoke" }, { reporter }));
    if (reason) Object.assign(failure, { code: voiceCaptureFailureCode(error) });
    throw failure;
  }
}

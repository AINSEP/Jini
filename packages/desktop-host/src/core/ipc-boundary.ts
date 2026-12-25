import { describeActionFailureCopy, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';

export interface DesktopIpcErrorOptions {
  reporter?: ActionFailureReporter | undefined;
}

// Keep Error's default name in the rejection text that Electron sends to the renderer.
class DesktopIpcInvokeError extends Error {}

function isPromiseResult(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    && typeof (value as Partial<PromiseLike<unknown>>).then === 'function';
}

/** Run trusted IPC work after sender and input checks. Electron keeps only the rejection's text. */
export function runDesktopIpc<T>(
  { work, step, message }: { work: () => T; step: string; message: string },
  { reporter }: DesktopIpcErrorOptions = {},
): T {
  const fail = (error: unknown): never => {
    throw new DesktopIpcInvokeError(describeActionFailureCopy({ error, step, message, operation: 'desktop.ipc.invoke' }, { reporter, includeRefusalCode: true }));
  };
  try {
    const result = work();
    // Electron accepts sync and async handlers. Preserve the registrar's return type and payload.
    return isPromiseResult(result) ? Promise.resolve(result).catch(fail) as T : result;
  } catch (error) {
    return fail(error);
  }
}

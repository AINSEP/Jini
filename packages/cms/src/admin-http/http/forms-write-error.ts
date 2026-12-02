import { formsWriteErrorAnswer } from "../routes/forms/write-error.js";

/** Framework-neutral legacy wire mapping; unknown errors fall through to the host's 500. */
export function formsWriteErrorWire({ err }: { err: unknown }, _optional = {}): { readonly status: number; readonly body: unknown } | null {
  return formsWriteErrorAnswer({ err, outwardErrorMessage: ({ error }) => error.message }) ?? null;
}

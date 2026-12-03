import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { describe, expect, it, vi } from "vitest";
import { createDirectoryRollbackReporter } from "../directory-rollback-log.js";

describe("createDirectoryRollbackReporter", () => {
  it("records the original rollback failure and hands the sink only safe copy", () => {
    const calls: Array<{ message: string; error: unknown }> = [];
    const record = vi.fn(() => ({ errorId: "ERR-1111-2222-3333-4444" }) as ReturnType<ErrorReporter["record"]>);
    const report = createDirectoryRollbackReporter({ log: required => calls.push(required) }, { reporter: { record } });
    const error = new Error("unhide failed");

    report({ error });

    expect(calls).toEqual([{ message: "[trash] Could not unhide the directory after a failed removal. (error ERR-1111-2222-3333-4444)", error: "ERR-1111-2222-3333-4444" }]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ error }));
  });

  it("does not call the sink until a failure is reported", () => {
    const calls: unknown[] = [];
    createDirectoryRollbackReporter({ log: (...args) => calls.push(args) });
    expect(calls).toEqual([]);
  });
});

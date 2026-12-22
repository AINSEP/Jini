import type { Response } from "express";

import { formatErrorForLog } from "@jini-ai/core";
import { tryRecordFailureReference } from "@jini-ai/core/errors/reporter";

import type { CommerceModuleOptional } from "./types.js";
import type { CommerceFailures, CommerceStorefrontWeb } from "./web.js";

export interface FailurePorts {
  newId: () => string;
  warn: (message: string) => void;
}

/** Without a host port, every failure is still logged in full under an id the buyer can quote. */
export function commerceFailures(
  { web, ports }: { web: Pick<CommerceStorefrontWeb, "failures">; ports: FailurePorts },
  optional: Pick<CommerceModuleOptional, "reporter" | "redaction"> = {},
): (res: Response) => CommerceFailures {
  const report: CommerceFailures["report"] = ({ error, operation }) => {
    const errorId = tryRecordFailureReference({ error, step: operation, operation }, { reporter: optional.reporter }) ?? ports.newId();
    ports.warn(`${operation} failed (error ${errorId}). Cause: ${formatErrorForLog({ error }, optional.redaction)}`);
    return { errorId };
  };
  const fallback: CommerceFailures = { report, reporter: { record: ({ error, operation }) => report({ error, operation }) } };
  return (res) => web.failures?.(res) ?? fallback;
}

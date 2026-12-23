import type { Response } from "express";

import { tryRecordFailureReference } from "@jini-ai/core/errors/reporter";
import type { Logger } from "@jini-ai/core/primitives";

import type { CommerceModuleOptional } from "./types.js";
import type { CommerceFailures, CommerceStorefrontWeb } from "./web.js";

export interface FailurePorts {
  newId: () => string;
  logger: Logger;
}

/** Without a host port, every failure is still logged under an id the buyer can quote. */
export function commerceFailures(
  { web, ports }: { web: Pick<CommerceStorefrontWeb, "failures">; ports: FailurePorts },
  optional: Pick<CommerceModuleOptional, "reporter"> = {},
): (res: Response) => CommerceFailures {
  const report: CommerceFailures["report"] = ({ error, operation }) => {
    const errorId = tryRecordFailureReference({ error, step: operation, operation }, { reporter: optional.reporter }) ?? ports.newId();
    ports.logger.warn({ message: `${operation} failed (error ${errorId}).` }, { error });
    return { errorId };
  };
  const fallback: CommerceFailures = { report, reporter: { record: ({ error, operation }) => report({ error, operation }) } };
  return (res) => web.failures?.(res) ?? fallback;
}

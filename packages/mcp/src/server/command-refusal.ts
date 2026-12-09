// Multiple installed copies share a symbol even though their class prototypes differ.
const COMMAND_REFUSAL = Symbol.for('@jini-ai/mcp/CommandRefusal');

/** A deliberate, model-safe refusal supplied by the command's host after policy or execution. */
export class CommandRefusal extends Error {
  readonly [COMMAND_REFUSAL] = true;
  readonly code: string;
  readonly userAction: string | undefined;

  constructor({ code, message, userAction }: { code: string; message: string; userAction?: string }) {
    super(message);
    this.name = 'CommandRefusal';
    this.code = code;
    this.userAction = userAction;
  }
}

/** Recognize another installed copy without treating an error name or JSON payload as trusted. */
export function isCommandRefusal(error: unknown): error is CommandRefusal {
  if (error === null || typeof error !== 'object') return false;
  const refusal = error as Partial<CommandRefusal>;
  if (!(error instanceof CommandRefusal) && refusal[COMMAND_REFUSAL] !== true) return false;
  const { code, message, userAction } = refusal;
  return typeof code === 'string' && typeof message === 'string' && (userAction === undefined || typeof userAction === 'string');
}

/** A deliberate, model-safe refusal supplied by the command's host after policy or execution. */
export class CommandRefusal extends Error {
  readonly code: string;
  readonly userAction: string | undefined;

  constructor({ code, message, userAction }: { code: string; message: string; userAction?: string }) {
    super(message);
    this.name = 'CommandRefusal';
    this.code = code;
    this.userAction = userAction;
  }
}

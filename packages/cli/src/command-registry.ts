/** Dispatches the first non-flag token after main.ts consumes global flag values. */
export type CommandHandler = (requiredArgs: { args: readonly string[] }) => void | Promise<void>;

export type CommandDispatchResult =
  | { kind: 'handled' }
  | { kind: 'not-found'; name: string }
  | { kind: 'empty' };

/** Command registration and asynchronous dispatch for the binary's private registry. */
export class CommandRegistry {
  constructor(_requiredArgs: Record<string, never> = {}) {}

  private readonly commands = new Map<string, CommandHandler>();

  /** Duplicate names fail rather than replacing a previously registered handler. */
  add({ name, handler }: { name: string; handler: CommandHandler }): this {
    if (this.commands.has(name)) throw new Error(`command "${name}" is already registered`);
    this.commands.set(name, handler);
    return this;
  }

  /** Pass every token except the command name through to its handler, including preceding flags. */
  async dispatch({ argv }: { argv: readonly string[] }): Promise<CommandDispatchResult> {
    const index = argv.findIndex(token => !token.startsWith('-'));
    if (index === -1) return { kind: 'empty' };
    const name = argv[index]!;
    const handler = this.commands.get(name);
    if (handler === undefined) return { kind: 'not-found', name };
    await handler({ args: [...argv.slice(0, index), ...argv.slice(index + 1)] });
    return { kind: 'handled' };
  }
}

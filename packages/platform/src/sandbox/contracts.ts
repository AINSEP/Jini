/** An absolute executable and its literal arguments. */
export interface Launch {
  command: string;
  args: readonly string[];
}

/** Host-selected access for one job. Paths must be absolute. */
export interface SandboxScope {
  staging?: string | undefined;
  readable: readonly string[];
  writable: readonly string[];
}

export interface SandboxOptions {
  label?: string;
  policy?: 'staging-only' | undefined;
  programFileOnly?: boolean | undefined;
  work?: string | undefined;
  install?: string;
}

export class SandboxUnavailable extends Error {
  readonly code = 'unavailable';

  constructor(message: string) {
    super(message);
    this.name = 'SandboxUnavailable';
  }
}

export interface Sandbox {
  ready?(): Promise<void>;
  wrap(launch: Launch, scope: SandboxScope): Promise<Launch>;
  refusal(error: unknown): SandboxUnavailable | undefined;
}

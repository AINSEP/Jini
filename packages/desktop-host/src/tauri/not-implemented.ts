/** Reports a native operation unavailable through the injected Tauri APIs. */
export class NotImplementedError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = 'NotImplementedError';
  }
}

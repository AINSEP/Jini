/** Explicitly unavailable Tauri capabilities, including recent directories. */
export class NotImplementedError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = 'NotImplementedError';
  }
}

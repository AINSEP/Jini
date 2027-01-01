/** Where in the app's own code an error was thrown. A path inside the app, never an absolute one. */
export interface ErrorLocation {
  readonly file: string;
  readonly line: number | null;
  readonly functionName: string | null;
}

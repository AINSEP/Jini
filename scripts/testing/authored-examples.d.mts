export function expectAuthoredExamples(
  descriptors: readonly { readonly id?: string; readonly name?: string; readonly inputExample?: unknown; readonly inputSchema?: unknown }[],
  ids: readonly string[],
): void;

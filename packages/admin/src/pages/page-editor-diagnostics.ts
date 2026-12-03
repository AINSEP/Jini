import { createConsoleLogger } from "@jini-ai/core/primitives";

/** Both editor transitions use the same host diagnostic port. */
export function recordPageEditorPhase(
  { phase }: { phase: string },
  { record, now = () => performance.now() }: { record?: ((required: { phase: string }) => void) | undefined; now?: () => number } = {},
): void {
  if (record) { record({ phase }); return; }
  createConsoleLogger({ prefix: "[page-editor]" }).info({ message: "interactive" }, { meta: { phase, ms: Math.round(now()) } });
}

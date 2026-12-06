import { readFileSync } from "node:fs";

export const dockStyles = readFileSync(new URL("../dock.css", import.meta.url), "utf8");
export const paneStyles = readFileSync(
  new URL("../../../../../../chat/src/react/features/chat-pane/styles.ts", import.meta.url), "utf8",
);

/** Collects all declaration blocks for an exact selector, including grouped/responsive rules.
 * This is a stylesheet guard; browser tests cover layout and contextual specificity. */
export function ruleFor(selector: string, { css = dockStyles }: { css?: string } = {}): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[,{}])\\s*${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "gm");
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(re)].map((match) => match[1]).join(";\n");
}

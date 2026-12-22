import { readFileSync } from "node:fs";

// A host loads the chat package's conversation-list sheet before dock.css, so the guards read both.
export const dockStyles = [
  "../../../../../../chat/src/react/styles/conversation-list.css",
  "../dock.css",
].map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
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

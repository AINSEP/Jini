import { DATA_TABLE_STYLES } from './data-table-styles.generated.js';

export { DATA_TABLE_STYLES };

const STYLE_MARKER = 'data-jini-data-table-styles';

/**
 * Make sure the dashboard-table rules are present where `node` renders: its shadow root when it
 * has one, otherwise its document head. Inserted FIRST, so a host stylesheet that restyles tables
 * still wins on equal specificity; a host that loads `@jini-ai/ui/interactive-ui.css` simply has
 * the same rules twice. Idempotent per root.
 */
export function ensureDataTableStyles({ node }: { readonly node: Node }, _options: Record<string, never> = {}): void {
  const doc = node.ownerDocument ?? (node as Document);
  const root = node.getRootNode();
  const container: ParentNode | null = root.nodeType === 11 && 'host' in root ? root as ShadowRoot : doc.head;
  if (!container) return;
  const existing = container.querySelector(`:scope > style[${STYLE_MARKER}]`);
  if (existing) {
    if (existing.textContent !== DATA_TABLE_STYLES) existing.textContent = DATA_TABLE_STYLES;
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_MARKER, 'true');
  style.textContent = DATA_TABLE_STYLES;
  container.prepend(style);
}

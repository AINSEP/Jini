import { computePosition, repositionSelectPopover, type PanelPosition } from '@jini-ai/ui/admin-widgets';
export { focusableInDomOrder, computePosition, buildOptionId, resolveTabTarget, edgeHighlightIndex, highlightedOptionOrNull, applyHighlightKey } from '@jini-ai/ui/admin-widgets';

/** Preserve the published widget helper while sharing the UI's geometry and visibility checks. */
export function repositionOrClose(
  { trigger, onOutOfView, setPosition }: { trigger: HTMLElement; onOutOfView: () => void; setPosition: (position: PanelPosition) => void },
  _optional: Record<string, never> = {},
) {
  repositionSelectPopover({ trigger, measurePosition: computePosition, setPosition }, { onOutOfView });
}

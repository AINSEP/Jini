/** The host owns color; a provider only paints with the tokens applied here. */
import type { DiagramTheme } from '@jini-ai/core/contracts/diagrams';

export const DEFAULT_DIAGRAM_THEME: DiagramTheme = { mode: 'auto' };

/** Apply only diagram tokens; a provider cannot use theme input to style unrelated host chrome. */
export function applyDiagramTheme(
  { element, theme }: { element: HTMLElement; theme: DiagramTheme },
  _options: Record<string, never> = {},
): void {
  for (const key of Array.from(element.style)) if (key.startsWith('--jini-diagram-')) element.style.removeProperty(key);
  for (const [key, value] of Object.entries(theme.tokens ?? {})) {
    if (/^--jini-diagram-[a-z0-9-]+$/.test(key)) element.style.setProperty(key, value);
  }
  element.dataset.diagramTheme = theme.mode;
  element.classList.toggle('dark', theme.mode === 'dark');
}

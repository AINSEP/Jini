/** @file How many rows each second-row panel of a tab holds, so that the row can say so and the tab can
 * open on the first one that has any. */
import { useState, type ReactNode } from 'react';
import type { ObservabilityPanel, ObservabilityPanelContext } from '@jini-ai/core/contracts/observability-module';
import { useRead } from './use-read.js';

export interface PanelCount {
  readonly rows: number;
  /** True when there are more than `rows`. */
  readonly truncated: boolean;
}

export type PanelCounter = (context: ObservabilityPanelContext<ReactNode>) => Promise<PanelCount>;

type Countable = ObservabilityPanel<ReactNode> & { readonly count?: PanelCounter | undefined };

export function countLabel({ rows, truncated }: PanelCount): string {
  return truncated ? `${rows}+` : String(rows);
}

/** `pending` until the counts of this tab have been read once. A count that cannot be read is left out:
 * the panel itself shows the failure. */
export function useTabCounts(tabId: string, panels: readonly Countable[], context: ObservabilityPanelContext<ReactNode>) {
  const counted = panels.filter(panel => panel.count !== undefined);
  const { value } = useRead(async () => {
    const answers = await Promise.allSettled(counted.map(async panel => [panel.id, await panel.count!(context)] as const));
    return { tabId, counts: new Map(answers.flatMap(answer => (answer.status === 'fulfilled' ? [answer.value] : []))) };
  }, context.scope, tabId);
  const counts = value?.tabId === tabId ? value.counts : undefined;
  return { counts, pending: counted.length > 0 && counts === undefined };
}

/** The panel to show when the address names none: the first with rows, chosen once for each visit so
 * that a new time range does not move the person elsewhere. */
export function useFirstWithRows({ tabId, panels, named, counts }: {
  tabId: string; panels: readonly Countable[]; named: boolean; counts: ReadonlyMap<string, PanelCount> | undefined;
}): string | undefined {
  const [chosen, setChosen] = useState<{ readonly tabId: string; readonly panelId: string }>();
  if (chosen !== undefined && (named || chosen.tabId !== tabId)) setChosen(undefined);
  if (named) return undefined;
  if (chosen?.tabId === tabId) return chosen.panelId;
  if (counts === undefined) return undefined;
  const first = panels.find(panel => (counts.get(panel.id)?.rows ?? 0) > 0) ?? panels[0]!;
  setChosen({ tabId, panelId: first.id });
  return first.id;
}

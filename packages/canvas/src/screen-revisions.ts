import type { CanvasScreen, CanvasSnapshot } from './contracts.js';

function content({ revision: _revision, ...fields }: CanvasScreen): string {
  return JSON.stringify(fields);
}

function revise(screen: CanvasScreen, prior: CanvasScreen | undefined, restoring: boolean): CanvasScreen {
  // Older records begin at revision zero. Restoring a trashed record is an intervening change.
  if (!prior) return screen;
  if (!restoring && content(screen) === content(prior)) return prior;
  return { ...screen, revision: (prior.revision ?? 0) + 1 };
}

/** Keep the screen fence monotonic on edits and checkpoint restoration through legacy tools. */
export function revisionLegacyScreens(before: CanvasSnapshot, next: CanvasSnapshot, now: () => number): CanvasSnapshot {
  const active = new Map(before.screens.map(row => [row.id, row]));
  const trash = new Map(before.screenTrash?.map(row => [row.id, row]));
  const screens = next.screens.map(screen => revise(screen, active.get(screen.id) ?? trash.get(screen.id)?.screen, trash.has(screen.id)));
  const remaining = new Set(screens.map(row => row.id));
  for (const screen of before.screens) {
    // Restoring a checkpoint that predates a screen retains its ID as a Trash record.
    if (!remaining.has(screen.id)) trash.set(screen.id, { id: screen.id, screen, deletedAt: now() });
  }
  return { ...next, screens, screenTrash: [...trash.values()].filter(row => !remaining.has(row.id)) };
}

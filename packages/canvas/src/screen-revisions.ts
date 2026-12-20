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
  const plannedTrash = new Map(next.screenTrash?.map(row => [row.id, row]));
  for (const screen of before.screens) {
    // Active records cannot also have a tombstone.
    if (remaining.has(screen.id)) continue;
    // Restoring a checkpoint that predates a screen retains its ID as a Trash record.
    const revision = (screen.revision ?? 0) + 1;
    const planned = plannedTrash.get(screen.id);
    // A planner has already recorded this removal. An older checkpoint tombstone cannot fence it.
    trash.set(screen.id, planned?.screen.revision === revision
      ? planned
      : { id: screen.id, screen: { ...screen, revision }, deletedAt: now() });
  }
  return { ...next, screens, screenTrash: [...trash.values()].filter(row => !remaining.has(row.id)) };
}

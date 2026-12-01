import type { MenuRepoPort } from "./repo.memory.js";
import type { NavLocationBindingRepoPort } from "./ports.js";
import type { NavMenuEntry } from "./types.js";

/** Update only the displaced menu; callers own their transaction, bindings and event timing. */
export async function displaceLocation({ deps, workspaceId, menuId, locationKey, now }: {
  deps: { repo: MenuRepoPort; bindingRepo: NavLocationBindingRepoPort };
  workspaceId: string;
  menuId: string;
  locationKey: string;
  now: string;
}): Promise<NavMenuEntry | null> {
  const binding = await deps.bindingRepo.findByLocation({ workspaceId, locationKey });
  if (!binding || binding.menuId === menuId) return null;
  const displaced = await deps.repo.findById({ workspaceId, id: binding.menuId });
  if (!displaced) return null;
  const updated: NavMenuEntry = {
    ...displaced,
    locations: displaced.locations.filter((key) => key !== locationKey),
    updatedAt: now,
    version: displaced.version + 1,
  };
  await deps.repo.save(updated, { expectedVersion: displaced.version });
  return updated;
}

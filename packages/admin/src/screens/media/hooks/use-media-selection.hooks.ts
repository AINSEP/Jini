import { useRef, useState } from "react";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import type { MediaController } from "./use-media.hooks.js";

/** The ticked items the current grid shows: an action never reaches an item the operator cannot see. */
function onScreen(checked: ReadonlyMap<string, AdminMedia>, visible: readonly AdminMedia[] | undefined): ReadonlyMap<string, AdminMedia> {
  if (!visible) return checked;
  const ids = new Set(visible.map(item => item.id));
  return new Map([...checked].filter(([id]) => ids.has(id)));
}

export function useMediaSelection(
  { trashMany, visibleMedia }: Pick<MediaController, "trashMany"> & { visibleMedia?: readonly AdminMedia[] | undefined },
) {
  const [checked, setSelected] = useState<ReadonlyMap<string, AdminMedia>>(() => new Map());
  const selected = onScreen(checked, visibleMedia);
  const [failures, setFailures] = useState<Awaited<ReturnType<NonNullable<MediaController["trashMany"]>>>>([]);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  function toggle(item: AdminMedia) {
    if (busy.current) return;
    setSelected(current => {
      const next = new Map(current);
      if (!next.delete(item.id)) next.set(item.id, item);
      return next;
    });
  }

  async function trashSelected() {
    if (busy.current || selected.size === 0 || !trashMany) return;
    busy.current = true;
    setPending(true);
    setFailures([]);
    // The operation keeps this list, whatever the grid shows by the time it finishes.
    const items = [...selected.values()];
    try {
      const failed = await trashMany(items);
      setFailures(failed);
      setSelected(new Map(failed.map(({ item }) => [item.id, item])));
    } catch {
      // A host port can reject the whole operation. Leave every item selected for retry.
      setFailures(items.map(item => ({ item, reason: "" })));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { selected, toggle, pending, failures, trashSelected };
}

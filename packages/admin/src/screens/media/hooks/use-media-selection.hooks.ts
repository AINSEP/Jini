import { useRef, useState } from "react";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import type { MediaController } from "./use-media.hooks.js";

export function useMediaSelection({ trashMany }: Pick<MediaController, "trashMany">) {
  const [selected, setSelected] = useState<ReadonlyMap<string, AdminMedia>>(() => new Map());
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

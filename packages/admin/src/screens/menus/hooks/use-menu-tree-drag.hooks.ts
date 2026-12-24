import { useRef, useState, type DragEvent } from "react";
import { fitsMaxDepth } from "./menu-tree.js";
import type { MenuEditorController } from "./use-menu-editor.hooks.js";

type Position = Parameters<NonNullable<MenuEditorController["moveTo"]>>[0]["position"];

function dropPosition(event: DragEvent<HTMLDivElement>): Position {
  const rect = event.currentTarget.getBoundingClientRect();
  const fraction = (event.clientY - rect.top) / rect.height;
  if (fraction < 0.25) return "before";
  if (fraction > 0.75) return "after";
  return "inside";
}

function dropStyle(position: Position | undefined) {
  // Inset marks leave the row geometry stable while the pointer crosses an edge.
  if (position === "before") return { boxShadow: "inset 0 2px var(--jini-accent)" };
  if (position === "after") return { boxShadow: "inset 0 -2px var(--jini-accent)" };
  if (position === "inside") return { outline: "2px solid var(--jini-accent)" };
  return undefined;
}

export function useMenuTreeDrag({ editor }: { editor: MenuEditorController }) {
  const source = useRef<{ path: number[]; tree: MenuEditorController["items"] } | null>(null);
  const [target, setTarget] = useState<{ id: string; position: Position } | null>(null);
  const reset = () => { source.current = null; setTarget(null); };

  return (id: string, path: number[]) => {
    if (!editor.moveTo || editor.saving) return undefined;
    // Paths describe a particular tree. A refresh or edit during a drag makes them stale.
    const canDrop = (position: Position) => {
      const from = source.current?.tree === editor.items ? source.current.path : undefined;
      return from !== undefined && !from.every((index, depth) => path[depth] === index)
        && fitsMaxDepth({ items: editor.items, from, to: path, position }, { maxDepth: editor.maxDepth });
    };
    return {
      handle: {
        draggable: true,
        onDragStart: (event: DragEvent<HTMLSpanElement>) => {
          source.current = { path, tree: editor.items };
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", id);
        },
        onDragEnd: reset,
      },
      target: {
        style: dropStyle(target?.id === id ? target.position : undefined),
        onDragOver: (event: DragEvent<HTMLDivElement>) => {
          const position = dropPosition(event);
          // The edge zones of a row can fit where "inside" is too deep: clear the old mark.
          if (!canDrop(position)) return setTarget(null);
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setTarget({ id, position });
        },
        onDragLeave: (event: DragEvent<HTMLDivElement>) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setTarget(previous => previous?.id === id ? null : previous);
        },
        onDrop: (event: DragEvent<HTMLDivElement>) => {
          const position = dropPosition(event);
          if (!canDrop(position)) return;
          event.preventDefault();
          editor.moveTo?.({ from: source.current!.path, to: path, position });
          reset();
        },
      },
    };
  };
}

import { useRef, useState, type DragEvent } from "react";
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
    const canDrop = () => source.current?.tree === editor.items && !source.current.path.every((index, depth) => path[depth] === index);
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
          if (!canDrop()) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setTarget({ id, position: dropPosition(event) });
        },
        onDragLeave: (event: DragEvent<HTMLDivElement>) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setTarget(previous => previous?.id === id ? null : previous);
        },
        onDrop: (event: DragEvent<HTMLDivElement>) => {
          if (!canDrop()) return;
          event.preventDefault();
          editor.moveTo?.({ from: source.current!.path, to: path, position: dropPosition(event) });
          reset();
        },
      },
    };
  };
}

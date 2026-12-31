import { useImperativeHandle, useRef, type ReactElement, type ReactNode } from 'react';
import { useBoardRuntime, useBoardSnapshot } from './board-hooks.js';
import { useCanvasGuards } from './canvas-guards.js';
import { DragGuidesOverlay } from './GuidesOverlay.js';
import { ScreenFrame } from './ScreenFrame.js';
import { VectorCard } from './VectorCard.js';
import type { BoardCanvasProps, BoardLayoutHandle, BoardSceneElement } from './ports.js';

function screenContent({ element, props }: { element: BoardSceneElement; props: BoardCanvasProps }): ReactNode {
  const { board, documents } = props;
  const screen = board.screens.find(row => row.id === element.id);
  if (!screen) return null;
  if (documents.renderScreen) return documents.renderScreen({ screen, element, board });
  const marks = documents.marks?.({ screenId: screen.id, board });
  return <ScreenFrame assets={documents.assets?.({ screen, board })} screen={screen} element={element} showRulers={props.showRulers ?? false} body={documents.resolveDocument({ screen, board })} {...(marks ? { marks } : {})} />;
}

function content({ element, props }: { element: BoardSceneElement; props: BoardCanvasProps }): ReactNode {
  if (element.kind === 'note') return <div style={{ whiteSpace: 'pre-wrap', padding: 8 }}>{element.text}</div>;
  // Vector geometry is already part of the board projection and requires no asset lookup.
  if (element.kind === 'vector') return <VectorCard id={element.id} path={element.path} fill={element.fill} stroke={element.stroke} />;
  if (element.kind === 'image') return props.documents.renderImage?.({ element, board: props.board });
  return element.kind === 'screen' ? screenContent({ element, props }) : null;
}

function conflictNotice({ props, handle }: { props: BoardCanvasProps; handle: BoardLayoutHandle }): ReactNode {
  if (props.renderLayoutConflict) return props.renderLayoutConflict({ discardConflict: handle.discardConflict });
  if (props.onSaveFailure) return null;
  return <div role="status" style={{ position: 'absolute', insetInline: 12, bottom: 12, zIndex: 2 }}>Board changes could not be saved.
    <button type="button" onClick={handle.discardConflict}>Discard unsaved changes and reload the board</button>
  </div>;
}

function MountedBoard({
  props, useBoardSnapshotHook = useBoardSnapshot, useBoardRuntimeHook = useBoardRuntime, useCanvasGuardsHook = useCanvasGuards,
}: {
  props: BoardCanvasProps;
  useBoardSnapshotHook?: typeof useBoardSnapshot;
  useBoardRuntimeHook?: typeof useBoardRuntime;
  useCanvasGuardsHook?: typeof useCanvasGuards;
}): ReactElement {
  const board = useBoardSnapshotHook(props);
  const liveProps = { ...props, board };
  const root = useRef<HTMLDivElement>(null);
  const runtime = useBoardRuntimeHook({ props: liveProps });
  useImperativeHandle(props.layoutRef, () => runtime.handle, [runtime.handle]);
  useCanvasGuardsHook({ root, viewport: runtime.viewport, props: liveProps, refresh: runtime.handle.refresh });
  const { Surface } = props.scene;
  return <div ref={root} className={props.className} style={{ position: 'relative', width: '100%', height: '100%' }}>
    <Surface boardId={board.id} mode={runtime.layoutConflict ? 'read-only' : props.mode} initialScene={runtime.initialScene} onConnect={runtime.onConnect} onChange={runtime.onChange}
      {...(runtime.adjustCardDrag ? { adjustCardDrag: runtime.adjustCardDrag } : { onCardDrag: runtime.onCardDrag })}
      renderItem={element => <div style={{ width: '100%', height: '100%', pointerEvents: props.interactiveCards ? 'auto' : 'none' }}>{content({ element, props: liveProps })}</div>} />
    {runtime.dragGuides && <DragGuidesOverlay {...runtime.dragGuides} />}
    {runtime.layoutConflict ? conflictNotice({ props, handle: runtime.handle }) : null}
    {props.renderCopy?.({ board, selectedIds: runtime.selectedIds })}
  </div>;
}

export function BoardCanvas(props: BoardCanvasProps): ReactElement {
  // A new board ID gets a new projection, subscription and editor undo history.
  return <MountedBoard key={props.board.id} props={props} />;
}

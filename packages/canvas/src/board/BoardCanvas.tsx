import { useImperativeHandle, useRef, type ReactElement, type ReactNode } from 'react';
import { useBoardRuntime, useBoardSnapshot } from './board-hooks.js';
import { useCanvasGuards } from './canvas-guards.js';
import { ScreenFrame } from './ScreenFrame.js';
import type { BoardCanvasProps, BoardSceneElement } from './ports.js';

function content({ element, props }: { element: BoardSceneElement; props: BoardCanvasProps }): ReactNode {
  const { board, documents } = props;
  if (element.kind === 'note') return <div style={{ whiteSpace: 'pre-wrap', padding: 8 }}>{element.text}</div>;
  if (element.kind === 'image') return documents.renderImage?.({ element, board });
  if (element.kind !== 'screen') return null;
  const screen = board.screens.find(row => row.id === element.id);
  if (!screen) return null;
  if (documents.renderScreen) return documents.renderScreen({ screen, element, board });
  const marks = documents.marks?.({ screenId: screen.id, board });
  return <ScreenFrame screen={screen} element={element} body={documents.resolveDocument({ screen, board })} {...(marks ? { marks } : {})} />;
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
  useImperativeHandle(props.layoutRef, () => ({ flushLayout: runtime.flushLayout }), [runtime.flushLayout]);
  useCanvasGuardsHook({ root, viewport: runtime.viewport, props: liveProps });
  const { Surface } = props.scene;
  return <div ref={root} className={props.className} style={{ position: 'relative', width: '100%', height: '100%' }}>
    <Surface boardId={board.id} mode={props.mode} initialScene={runtime.initialScene} onConnect={runtime.onConnect} onChange={runtime.onChange}
      renderItem={element => <div style={{ width: '100%', height: '100%', pointerEvents: 'none' }}>{content({ element, props: liveProps })}</div>} />
    {runtime.layoutConflict && !props.onSaveFailure ? <div role="alert">Board changes were not saved. Reload the current board before editing again.</div> : null}
    {props.renderCopy?.({ board, selectedIds: runtime.selectedIds })}
  </div>;
}

export function BoardCanvas(props: BoardCanvasProps): ReactElement {
  // A new board ID gets a new projection, subscription and editor undo history.
  return <MountedBoard key={props.board.id} props={props} />;
}

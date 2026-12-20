/**
 * The one real "swap point" this feature needs: the embedded Excalidraw
 * engine itself. Everything else (save/export/scene-change callbacks) is
 * already a plain React prop with no transport behind it, so it stays on
 * `SketchEditorProps` rather than being duplicated here. `dependencies.ts`
 * binds the real `@excalidraw/excalidraw` package to this port; a host's
 * tests (and this package's own) can bind a lightweight fake instead so
 * component tests don't have to mount real canvas-based Excalidraw.
 * The binding now lives under adapters/excalidraw; these legacy type names are type-only.
 */
import type { ComponentType, ReactElement, ReactNode } from 'react';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  ExcalidrawProps,
} from '../adapters/excalidraw/types.js';
import type { OrderedExcalidrawElement } from '../adapters/excalidraw/types.js';

export type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  ExcalidrawProps,
  OrderedExcalidrawElement,
};

export interface SketchMainMenuItemProps {
  onClick: () => void;
  disabled?: boolean;
  icon?: ReactNode;
  'aria-label'?: string;
  'data-testid'?: string;
  children?: ReactNode;
}

export interface SketchMainMenuComponent {
  (props: { children?: ReactNode }): ReactElement | null;
  Item: ComponentType<SketchMainMenuItemProps>;
  Separator: ComponentType<Record<string, never>>;
  DefaultItems: {
    SearchMenu: ComponentType<Record<string, never>>;
    Help: ComponentType<Record<string, never>>;
    ChangeCanvasBackground: ComponentType<Record<string, never>>;
  };
}

export interface SketchExportToSvgOptions {
  elements: readonly OrderedExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
}

export interface SketchExportToBlobOptions extends SketchExportToSvgOptions {
  mimeType?: string;
  exportPadding?: number;
}

export interface SketchEditorEnginePort {
  /** The `<Excalidraw>` component itself. */
  Excalidraw: ComponentType<ExcalidrawProps>;
  /** Excalidraw's composable `<MainMenu>` + subcomponents. */
  MainMenu: SketchMainMenuComponent;
  /** Rasterizes the current scene to a `Blob`. */
  exportToBlob: (opts: SketchExportToBlobOptions) => Promise<Blob>;
  /** Renders the drawing as SVG when supported by the engine. */
  exportToSvg?: ((opts: SketchExportToSvgOptions) => Promise<SVGSVGElement>) | undefined;
}

export interface SketchSvgExport {
  bytes: Uint8Array;
  mime: 'image/svg+xml';
}

export interface SketchEditorDependencies {
  engine: SketchEditorEnginePort;
}

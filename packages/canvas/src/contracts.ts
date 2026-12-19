export interface CanvasPosition {
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
}

export interface CanvasScreen extends CanvasPosition {
  readonly id: string;
  readonly title?: string;
  readonly html: string;
  readonly css?: string;
  readonly viewportWidth: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasBoardItem extends CanvasPosition {
  readonly id: string;
  readonly kind: 'image' | 'note' | 'arrow' | 'box';
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly assetRef?: string;
}

export interface CanvasDrawingElement {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly version: number;
  readonly isDeleted?: boolean;
  readonly [key: string]: unknown;
}

export interface CanvasHotspot {
  readonly id: string;
  readonly screenId: string;
  readonly handle: string;
  readonly action: 'navigate' | 'back' | 'overlay';
  readonly targetId?: string;
}

export interface CanvasFlowState {
  readonly screenId: string;
  readonly history: readonly string[];
  readonly overlayId?: string;
}

export type CanvasComponentPropertyType = 'text' | 'boolean';

export interface CanvasComponent {
  readonly id: string;
  readonly text: string;
  /** Authored inner HTML for rich instances. `data-prop` elements are filled from instance props. */
  readonly html?: string;
  /** Declared type of each `data-prop` slot name in `html`. */
  readonly properties?: Readonly<Record<string, CanvasComponentPropertyType>>;
}

export interface CanvasInstance {
  readonly screenId: string;
  readonly handle: string;
  readonly componentId: string;
  readonly override?: string;
  /** Per-instance values for the definition's declared properties. A boolean slot shows when true. */
  readonly props?: Readonly<Record<string, string | boolean>>;
}

export interface CanvasToken {
  readonly name: string;
  readonly type: 'color' | 'length' | 'number';
  readonly value: string;
}

export interface CanvasInlineDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

export interface CanvasTokenReference {
  readonly property: string;
  readonly name: string;
  /** Board token value. Absent when the referenced token is not defined on this board. */
  readonly value?: string;
}

export interface CanvasProbableToken {
  readonly property: string;
  readonly name: string;
  readonly type: CanvasToken['type'];
  readonly value: string;
}

export interface CanvasInspectBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasComputedInspection {
  readonly box: CanvasInspectBox;
  readonly styles: Readonly<Record<string, string>>;
}

export interface CanvasInspection {
  readonly revision: number;
  readonly screenId: string;
  readonly handle: string;
  readonly declarations: readonly CanvasInlineDeclaration[];
  readonly tokens: readonly CanvasTokenReference[];
  readonly probableTokens: readonly CanvasProbableToken[];
  /** Outermost handled ancestor first. Empty when no handled element wraps this handle. */
  readonly ancestorPath: readonly string[];
  readonly instance?: CanvasInstance;
  /** Present only when the host bound an inspect port. */
  readonly computed?: CanvasComputedInspection;
}

export interface CanvasSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly startScreenId?: string;
  readonly screens: readonly CanvasScreen[];
  readonly hotspots: readonly CanvasHotspot[];
  readonly components: readonly CanvasComponent[];
  readonly instances: readonly CanvasInstance[];
  readonly tokens: readonly CanvasToken[];
  readonly items: readonly CanvasBoardItem[];
  readonly drawing: readonly CanvasDrawingElement[];
}

export type CanvasTurnStatus = 'completed' | 'failed' | 'cancelled';
export type CanvasCheckpointStatus = CanvasTurnStatus | 'in-progress' | 'restore';

export interface CanvasCheckpoint {
  readonly id: string;
  readonly boardId: string;
  readonly principalId: string;
  readonly runId: string;
  readonly status: CanvasCheckpointStatus;
  readonly before: CanvasSnapshot;
  readonly after: CanvasSnapshot;
}

export interface CanvasChange {
  readonly id: string;
  readonly kind: 'screen' | 'hotspot' | 'component' | 'instance' | 'token' | 'item' | 'drawing' | 'flow';
  readonly change: 'added' | 'removed' | 'updated';
}

export interface CanvasMarkupGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly truncated: boolean;
}

export type CanvasMime = 'image/png' | 'application/pdf';
export interface CanvasArtifact {
  readonly ref: string;
  readonly revision: number;
  readonly mime: CanvasMime;
  readonly geometry?: CanvasMarkupGeometry;
}

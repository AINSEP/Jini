// The command surface lands in a later lane. Loading the package name needs no browser peers.
// The command surface is now available, and browser peers are still opt-in.
export { createDesignCanvas, type DesignCanvas, type DesignCanvasOptions } from './registrations.js';
export { createCanvasHtmlPort } from './html-source-port.js';
export { designCommandSchemas, type DesignCommandId, type DesignCommandInput } from './schemas.js';
export { stepFlow } from './commands/flow.js';
export { diffCheckpoint } from './commands/checkpoint.js';
export { arrangeBoard, saveBoardLayout, type BoardArrangement } from './commands/board.js';
export type * from './contracts.js';
export type {
  BoardStorePort, CanvasAuditViolation, CanvasCommit, CanvasElement, CanvasHtmlPort, CanvasLintChecks, CanvasLintPort, CanvasLintRequest, CanvasMeasurePort, CanvasMeasureRequest, CanvasOutputPort,
  CanvasRenderPort, CanvasSignal, CanvasSourceAnalysis, CanvasSourceAnalyzer, CanvasSourceAttribute, CanvasSourceNode,
  CanvasSourceProblem, CanvasSourceRange, CanvasStore, CanvasTurn, DesignCanvasDependencies,
} from './ports.js';
export { bindCanvasDesignCommands } from './design-commands.js';
export type { BoardRef, CanvasDesignCommandPolicy, CanvasDesignCommandPorts, CanvasDesignCommands, DesignMutation, Screen, ScreenFields, ScreenRef, SketchMark } from './design-commands.js';
export type { CanvasPathOpsPort, CanvasPathOperation } from './vector/ports.js';

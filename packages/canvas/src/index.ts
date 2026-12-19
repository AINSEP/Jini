// The command surface lands in a later lane. Loading the package name needs no browser peers.
// The command surface is now available, and browser peers are still opt-in.
export { createDesignCanvas, type DesignCanvas } from './registrations.js';
export { createCanvasHtmlPort } from './html-source-port.js';
export { designCommandSchemas, type DesignCommandId, type DesignCommandInput } from './schemas.js';
export { stepFlow } from './commands/flow.js';
export { diffCheckpoint } from './commands/checkpoint.js';
export { arrangeBoard, saveBoardLayout, type BoardArrangement } from './commands/board.js';
export { booleanVector, createVector } from './commands/vector.js';
export type * from './contracts.js';
export type * from './ports.js';
export type * from './vector/ports.js';
export type { BoardRef, CanvasDesignCommandPorts, CanvasDesignCommands, DesignMutation, Screen, ScreenFields, ScreenRef, SketchMark } from './design-commands.js';

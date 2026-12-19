/** Node-only local project adapter; universal contracts live in ../core/project. */
export { openFileTreeProject } from './project.js';
export type { OpenFileTreeProjectInput, OpenFileTreeProjectOptions } from './project.js';
export type { FileTreePolicy } from './paths.js';
export * from '../core/project.js';
export type { ProjectFilesystemPort } from '../core/project-filesystem.js';
export { readNativeWriteEvidence } from './native-evidence.js';

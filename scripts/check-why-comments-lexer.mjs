import { tsImport } from 'tsx/esm/api';

export const { extractComments } = await tsImport('../packages/devops/src/host-checks/why-comments-lexer.ts', import.meta.url);

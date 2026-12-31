// Paths and distinguishing symbols from the app audits. Keep source snippets
// minimal so changes to unrelated app implementation do not affect calibration.
export const auditSources = [
  ['marketing host CSV lead import', 'apps/server/src/composition/lead-import.ts', "import Papa from 'papaparse'; import { createFileReader } from '@jini-ai/file-processor'; export function bindLeadImport() {}", '@jini-ai/file-processor'],
  ['marketing host spreadsheet plugin', 'plugins/spreadsheets/index.ts', "import * as aq from 'arquero'; export function queryRows() {}", '@jini-ai/file-processor/read/xlsx'],
  ['assistant host agent plugin RPC', 'plugins/agent/apply-to-jobs/rpc.mjs', '', '@jini-ai/mcp'],
  ['assistant host scheduler', 'packages/scheduler/src/adapters/cron.ts', "import { Cron } from 'croner'; export function nextOccurrence() {}", '@jini-ai/daemon'],
  ['assistant host memory', 'packages/memory/src/index.ts', "export { createMemory } from './memory.js';", '@jini-ai/memory'],
  ['CMS host voice', 'apps/admin/src/features/voice-input/hooks/use-push-to-talk.hooks.ts', "import { describeAvailability } from '@jini-ai/voice/react'; export function usePushToTalk() {}", '@jini-ai/voice/react'],
  ['CMS host Recharts provider', 'apps/website/src/server/runtime/composition/charts-recharts-source.ts', 'export const RECHARTS_RUNTIME_SOURCE = {};', '@jini-ai/agent-plugins/charts-recharts'],
  ['studio host job events', 'apps/server/src/http/job-events.ts', "export function jobEvents(res) { res.writeHead(200, { 'content-type': 'text/event-stream' }); }", '@jini-ai/http-kit'],
  ['studio host canvas history', 'features/canvas/src/history.ts', 'export type StoredHistory = unknown; export function record() {} export function historyActions() {}', '@jini-ai/core'],
  ['studio host project history', 'features/project/src/history.ts', 'export function remember() {} export function historyActions() {}', '@jini-ai/core'],
] as const;

export const appSources = [
  ['product canvas model', 'src/canvas/document-model.ts', 'export interface CanvasDocumentModel {}'],
  ['brand kit', 'src/brand-kit.ts', 'export function createBrandKit() {}'],
  ['FFmpeg engine wrapper', 'src/ffmpeg-engine.ts', 'export function createFfmpegEngine() {}'],
  ['test helper', 'tests/use-push-to-talk.ts', 'export function usePushToTalk() {}'],
] as const;

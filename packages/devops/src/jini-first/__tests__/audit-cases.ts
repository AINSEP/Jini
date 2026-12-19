// Minimal source excerpts reconstructed from the reported app audit paths and
// dependencies. These fixtures exercise the signals available in a PR or hook.
export const auditSources = [
  ['OM CSV lead import', 'src/lead-import.ts', "import Papa from 'papaparse'; export function importLeads() {}", '@jini-ai/file-processor'],
  ['OM spreadsheet plugin', 'plugins/spreadsheets/index.ts', "import * as aq from 'arquero'; export function queryRows() {}", '@jini-ai/file-processor/read/xlsx'],
  ['DIFM agent plugin RPC', 'plugins/agent/calendar/rpc.mjs', "process.stdin.on('data', () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0' })))", '@jini-ai/mcp'],
  ['DIFM scheduler', 'packages/scheduler/index.ts', "import { Cron } from 'croner'; export function scheduleRun() {}", '@jini-ai/daemon'],
  ['DIFM memory', 'packages/memory/index.ts', 'export function openMemory() {}', '@jini-ai/memory'],
  ['Tovu voice', 'src/use-push-to-talk.ts', 'export function usePushToTalk() {}', '@jini-ai/voice/react'],
  ['Tovu Recharts provider', 'src/charts-recharts-source.ts', 'export const chartsRechartsSource = {};', '@jini-ai/agent-plugins/charts-recharts'],
  ['Sanaa job events', 'http/job-events.ts', "export function jobEvents(res) { res.setHeader('Content-Type', 'text/event-stream'); }", '@jini-ai/http-kit'],
  ['Sanaa history', 'src/history.ts', 'export function recordCommandHistory() {}', '@jini-ai/core'],
] as const;

export const appSources = [
  ['product canvas model', 'src/canvas/document-model.ts', 'export interface CanvasDocumentModel {}'],
  ['brand kit', 'src/brand-kit.ts', 'export function createBrandKit() {}'],
  ['FFmpeg engine wrapper', 'src/ffmpeg-engine.ts', 'export function createFfmpegEngine() {}'],
  ['test helper', 'tests/use-push-to-talk.ts', 'export function usePushToTalk() {}'],
] as const;

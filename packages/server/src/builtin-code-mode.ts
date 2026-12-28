import { definePack } from '@jini-ai/core';
import { runToolScript } from '@jini-ai/sandbox/tool-script';
import { createCodeModeRegistration, type CodeModeOptions } from '@jini-ai/daemon';
import { defineJiniFeature, type JiniFeature } from './feature.js';

/** The host preset binds the sandbox interpreter unless the caller supplies another. */
export type CodeModeFeatureOptions = Omit<CodeModeOptions, 'runScript'> & Partial<Pick<CodeModeOptions, 'runScript'>>;

export function codeModeFeatures(options: CodeModeFeatureOptions | undefined): readonly JiniFeature[] {
  // Profiles can activate every permitted feature. An unconfigured script tool has no runnable pack.
  if (!options) return [];
  return [defineJiniFeature({
    id: 'codeMode', provides: ['tool:delegated'], requires: ['delegatedToolCalls'], defaultOn: true,
    compose: () => ({
      pack: definePack({ name: 'assistant.code', deps: [], services: () => ({}) }, {
        tools: () => [createCodeModeRegistration({ ...options, runScript: options.runScript ?? runToolScript })],
      }),
    }),
  })];
}

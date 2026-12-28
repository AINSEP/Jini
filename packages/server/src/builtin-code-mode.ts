import { definePack } from '@jini-ai/core';
import { createCodeModeRegistration, type CodeModeOptions } from '@jini-ai/daemon';
import { defineJiniFeature, type JiniFeature } from './feature.js';

export function codeModeFeatures(options: CodeModeOptions | undefined): readonly JiniFeature[] {
  // Profiles can activate every permitted feature. An unconfigured script tool has no runnable pack.
  if (!options) return [];
  return [defineJiniFeature({
    id: 'codeMode', provides: ['tool:delegated'], requires: ['delegatedToolCalls'], defaultOn: true,
    compose: () => ({
      pack: definePack({ name: 'assistant.code', deps: [], services: () => ({}) }, {
        tools: () => [createCodeModeRegistration(options)],
      }),
    }),
  })];
}

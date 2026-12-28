import { definePack } from '@jini-ai/core';
import { createCodeModeRegistration, type CodeModeOptions } from '@jini-ai/daemon';
import type { JiniFeature } from './feature.js';
import { configuredFeature, requireOptions } from './feature-options.js';

export function codeModeFeature(options: CodeModeOptions | undefined): JiniFeature {
  return configuredFeature(options, {
    id: 'codeMode', provides: ['tool:delegated'], requires: ['delegatedToolCalls'],
    compose: () => ({
      pack: definePack({ name: 'assistant.code', deps: [], services: () => ({}) }, {
        tools: () => [createCodeModeRegistration(requireOptions(options, 'codeMode', 'featureOptions.codeMode'))],
      }),
    }),
  });
}

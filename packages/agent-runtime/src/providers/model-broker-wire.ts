import { anthropicCredentialHeaders, anthropicRequestUrl } from './anthropic-messages.js';
import { googleCredentialHeaders, googleStreamGenerateContentUrl } from './google.js';
import { openAiHeaders, openAiRequestUrl } from './openai-chat.js';
import { observeAnthropic, observeGoogle, observeOpenAi } from './model-broker-observe.js';
import { validateAnthropic, validateGoogle, validateOpenAi } from './model-broker-validate.js';
import type { NativeModelProtocol, ProviderWire } from './model-broker-types.js';

export const nativeWire = {
  anthropic: Object.freeze<ProviderWire>({
    nativeSuffix: '/v1/messages', credentialHeader: 'x-api-key', validate: validateAnthropic, observe: observeAnthropic,
    outbound: ({ binding, apiKey }) => ({
      url: binding.endpoint ?? anthropicRequestUrl({ baseUrl: binding.origin }),
      headers: anthropicCredentialHeaders({ apiKey }),
    }),
  }),
  openai: Object.freeze<ProviderWire>({
    nativeSuffix: '/chat/completions', credentialHeader: 'authorization', validate: validateOpenAi, observe: observeOpenAi,
    outbound: ({ binding, apiKey }) => ({
      url: binding.endpoint ?? openAiRequestUrl({ baseUrl: binding.origin }),
      headers: openAiHeaders({ apiKey }),
    }),
  }),
  google: Object.freeze<ProviderWire>({
    nativeSuffix: '/v1beta/models/{model}:streamGenerateContent', credentialHeader: 'x-goog-api-key',
    validate: validateGoogle, observe: observeGoogle,
    outbound: ({ binding, apiKey }) => ({
      url: binding.endpoint ?? googleStreamGenerateContentUrl({ baseUrl: binding.origin, model: binding.model }),
      headers: googleCredentialHeaders({ apiKey }),
    }),
  }),
} satisfies Readonly<Record<NativeModelProtocol, ProviderWire>>;

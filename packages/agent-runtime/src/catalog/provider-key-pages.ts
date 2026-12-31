// Addresses of the page that makes the key. The catalog only has documentation pages.
export const providerKeyPages = {
  google: 'https://aistudio.google.com/apikey',
  anthropic: 'https://platform.claude.com/settings/keys',
  cohere: 'https://dashboard.cohere.com/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  groq: 'https://console.groq.com/keys',
  huggingface: 'https://huggingface.co/settings/tokens',
  mistral: 'https://console.mistral.ai/api-keys',
  openai: 'https://platform.openai.com/api-keys',
  opencode: 'https://opencode.ai/auth',
  'opencode-go': 'https://opencode.ai/auth',
  openrouter: 'https://openrouter.ai/keys',
  togetherai: 'https://api.together.ai/settings/api-keys',
  xai: 'https://console.x.ai',
} as const;

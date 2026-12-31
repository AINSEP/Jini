import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const aiderAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('aider', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => aiderAgentDef.fallbackModels }),
    mcpIsolation: 'no-client',
    id: 'aider',
    name: 'Aider',
    bin: 'aider',
    versionArgs: ['--version'],
    // Aider proxies to whatever LLM the user configures via `--model` and
    // routes through LiteLLM, so any concrete fallback list is necessarily
    // partial: only the CLI default is listed, and users can paste any id through
    // the custom-model input. LiteLLM provider/model spelling is accepted without
    // an extra `--provider` flag.
    // Historical selection criteria for the static rows replaced by live discovery.
    // Aider proxies to whatever LLM the user configures via `--model` and
    // routes through LiteLLM, so any concrete fallback list is necessarily
    // partial. These are the commonly recommended starting points from
    // aider.chat/docs; users can paste anything else through the custom-
    // model input. The id strings follow LiteLLM provider/model spelling
    // so Aider parses them without an extra `--provider` flag.

      // `gpt-4o` is stale — OpenAI's GPT-5.6 family replaced the old flagship/mini/nano naming
      // with named tiers (sol/terra/luna); `sol` is the flagship `gpt-4o` mapped to, bare (no
      // `openai/` prefix) to match this list's existing LiteLLM-provider-default spelling. See
      // `packages/ui/src/features/execution/constants.ts`'s OpenAI preset and
      // `scripts/check-model-fallback-freshness.ts`.

    // Asserted against `packages/ui/src/features/execution/constants.ts`'s current OpenAI preset
    // (gpt-5.6-sol/terra/luna). See `RuntimeAgentDef.fallbackModelsAssertedAt` and
    // `scripts/check-model-fallback-freshness.ts`.

    fallbackModels: [DEFAULT_MODEL_OPTION],
    // Aider's one-shot mode requires the prompt as `--message <text>` on
    // argv; neither `--message` nor `--message-file` accept `-` as a stdin
    // sentinel (it is treated as a literal filename), so we cannot pipe
    // the prompt in the way qwen does. Mirror the DeepSeek TUI
    // pattern: ship the prompt as argv with a conservative byte budget so
    // the /api/chat spawn path emits an actionable error before hitting
    // Windows' ~32 KB CreateProcess limit or Linux MAX_ARG_STRLEN.
    //
    // The suppression flags are all there to keep aider runnable without
    // a TTY:
    //   --yes-always                       — skip per-action confirmation
    //   --no-pretty                        — strip ANSI so stdout parses as plain text
    //   --no-stream                        — left as default (streaming on)
    //   --no-git / --no-auto-commits       — outside trusted CLI parity, the host uses a
    //                                        managed project workspace that
    //                                        is not the user's git repo, so
    //                                        the commit machinery has
    //                                        nothing useful to do here
    //   --no-suggest-shell-commands        — avoids a follow-up interactive prompt
    //   --no-show-model-warnings           — suppresses model-compat banners
    //                                        that would otherwise prefix every
    //                                        run with noise
    buildArgs: ({ prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options = {} } = {}) => {
      const args = [
        // See `RuntimeBuildOptions.permissionMode`'s doc: bypass is the default (unchanged
        // behavior) unless a caller explicitly opts into a restricted run. Without
        // `--yes-always` aider asks for confirmation instead of auto-approving; on the
        // daemon's non-TTY stdin that fails the action closed rather than performing it,
        // which is the conservative outcome restricted mode is asking for.
        ...(options.permissionMode !== 'restricted' ? ['--yes-always'] : []),
        '--no-pretty',
        // Managed scratch workspaces suppress git/shell; trusted parity uses Aider's own settings.
        ...(options.cliParity && options.permissionMode === 'bypass' && options.nativeToolAccess !== false ? [] : ['--no-git', '--no-auto-commits', '--no-suggest-shell-commands']),
        '--no-show-model-warnings',
      ];
      if (options.model && options.model !== 'default') {
        args.push('--model', options.model);
      }
      args.push('--message', prompt);
      return args;
    },
    maxPromptArgBytes: 30_000,
    // `buildArgs` pushes the prompt verbatim as the final argv element (pinned by
    // `defs/__tests__/argv-prompt-position.test.ts`), so prompt variants may fit that slot.
    argvPromptPosition: 'last',
    streamFormat: 'plain',
    installUrl: 'https://aider.chat/docs/install.html',
    docsUrl: 'https://aider.chat',
    // No `externalMcpInjection`: Aider has no native MCP client. Its published
    // config reference (aider.chat/docs) documents no MCP options as of mid-2026,
    // and the upstream MCP-support pull requests were closed unmerged — there is
    // no `--mcp-config`-equivalent surface to write into. It proxies to whatever
    // LiteLLM-routed model the user configures for chat completions only; there
    // is nowhere for a bridged tool call to land. Revisit if upstream ships a
    // client.
} satisfies RuntimeAgentDef;

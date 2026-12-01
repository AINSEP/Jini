# Jini cloud check — backlogjini

Checked `codex/fix-backlogjini` at `7ae796ee3008fe80b17851a47833778cec0c74ac` on `codex/cloud-check-backlogjini` with Node 24.22.1, pnpm 10.33.2, and Vitest 3.2.7.

## Listed tests

The brief lists each case twice, once with its test file path. The table records all seven distinct cases.

| Listed test | File | Status |
| --- | --- | --- |
| POST /api/proxy/:provider/stream — the generic catch-all > wires ollama’s registry entry to the matching deps.ollamaExecuteTool executor | `packages/daemon/src/http/__tests__/model-proxy.test.ts` | PASS now |
| decline survives recomposition with an absent activation and blocks boot and sign-in healing | `packages/agent-plugins/src/connect/__tests__/access-grants.unit.test.ts` | PASS now |
| decline survives recomposition with an enabled activation and blocks boot and sign-in healing | `packages/agent-plugins/src/connect/__tests__/access-grants.unit.test.ts` | PASS now |
| labels shipped packages and offers only their switch while keeping site removal in the same list | `packages/admin/src/screens/plugins/__tests__/plugins-single-list.unit.test.tsx` | PASS now |
| ollama proxy registration > invokes the injected ollamaExecuteTool for a tool_calls round and completes the loop | `packages/provider-plugins/src/model-proxy-ollama/__tests__/registration.test.ts` | PASS now |
| packed downstream consumer canary > rejects a missing installed provider API runOpenAiToolTurn | `scripts/__tests__/packed-consumer-canary.test.ts` | PASS now |
| published tarball export contracts > preserves already-public provider helpers while their compatibility policy is unresolved | `scripts/__tests__/public-tarball-surface.integration.test.ts` | PASS now |

## Targeted test commands

Commands ran from the indicated directory after `source /workspace/.tovu-build/env.sh`.

| Working directory | Command | Files passed | Tests passed | Tests failed |
| --- | --- | ---: | ---: | ---: |
| Checkout root | `npx vitest run scripts/__tests__/packed-consumer-canary.test.ts` | 1 | 12 | 0 |
| `packages/admin` | `npx vitest run src/screens/plugins/__tests__/plugins-single-list.unit.test.tsx` | 1 | 8 | 0 |
| `packages/agent-plugins` | `npx vitest run src/connect/__tests__/access-grants.unit.test.ts` | 1 | 37 | 0 |
| `packages/provider-plugins` | `npx vitest run src/model-proxy-ollama/__tests__/registration.test.ts` | 1 | 7 | 0 |
| `packages/daemon` | `npx vitest run src/http/__tests__/model-proxy.test.ts` | 1 | 315 | 0 |
| Checkout root | `npx vitest run scripts/__tests__/public-tarball-surface.integration.test.ts` | 1 | 9 | 0 |
| **Total** | | **6** | **388** | **0** |

The initial command from `packages/daemon` was `npx vitest run src/http/__tests__/model-proxy.test.ts src/model-proxy-ollama/__tests__/registration.test.ts`. It matched one file, which failed collection with a missing generated `@jini-ai/core/contracts/api-errors` module and executed zero tests. The registration file belongs to `packages/provider-plugins`.

I refreshed the lockfile dependencies with `CI=true pnpm install --frozen-lockfile --store-dir /workspace/.jini-cloud-pnpm-store` and built the prerequisites used by the daemon and tarball checks. The commands `pnpm --filter @jini-ai/core run build` and `pnpm --filter @jini-ai/protocol --filter @jini-ai/http-kit --filter @jini-ai/agent-runtime --filter @jini-ai/ui --filter @jini-ai/chat --filter @jini-ai/provider-plugins --no-bail run build` both exited 0. The final counts include one run per listed file.

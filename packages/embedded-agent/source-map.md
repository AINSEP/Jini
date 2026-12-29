# Source map

| Area | Source |
|---|---|
| Node host interface | `src/index.ts`, `src/contracts.ts` |
| Pi SDK session and lifecycle | `src/pi.ts` |
| Provider routing and credential transport | `src/provider.ts` |
| Pi extension and MCP discovery | `src/resources.ts` |
| Shell tools and approval binding | `src/shell.ts` |
| OpenCode SDK availability | `src/opencode.ts` |

The implementation uses the MIT-licensed Pi SDK. Run event mapping and delete
detection and review use the existing implementations in `@jini-ai/agent-runtime`.

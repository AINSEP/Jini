# Value-level redaction of tool results

## Flow at 8272cb10e

| Destination | Existing handling |
| --- | --- |
| Caller and model | daemon’s `tool-executor-output.ts` validates the raw success, adds guidance and byte-limits strings. It returns `output` without generic masking. Nested calls return that value to the parent. BYOK’s `mapToolExecutionResult` renders text, JSON or image blocks. |
| Run events | `delegated-tool-bridge.ts` splits human surfaces into UI events. Both the bridge and `agent-executor/child-input.ts` use `projectToolResultEvent` to separate image media and serialize the remainder to `tool_result.content`. The lifecycle appends this to EventLog. Neither projection nor storage masks fields. Child stdin uses the separate model result. |
| Audit | `tool-executor-audit.ts` retains phases, timing, IDs and optional detail. A successful completion has no output. `maxAuditRecords` bounds finished records. The attempt sink in `core/tool-audit.ts` records status and detail such as truncation, without the body. Keep both metadata-only to avoid retaining screenshots or other large results. |
| Observability | Core’s AI trace recorder consumes the event string in `onToolResult` → `emitTool`. Capture policy can omit or redact text, but has lost the original key/value context. No separate success body is sent to a span by the executor. |
| MCP serve | `mcp/src/bin/serve.ts` registers the delegated gateway. The daemon HTTP delegated route uses the bridge. MCP’s `server/tools/delegated-tool.ts` unwraps content envelopes or forwards JSON for rendering. This is the model path, with no general structural masking. Its canonical saved event is the bridge event. |

## Contract

At successful settlement, validate first, attach guidance, then use core’s public
`redactValue({ value })` to make a detached JSON snapshot before string truncation
can split a credential. Keep the snapshot private to the executor result so it
cannot be serialized alongside model output. Use it for event content and media after removing
returned UI surfaces. Human-only MCP-UI delivery is separate from tool_result and must preserve actionable confirmation resources. Apply the same boundary to wrapped results. Trace capture
inherits this protection from the event. Preserve failure codes and messages.

Keep model output unchanged by default because tools can deliberately issue
credentials. With `createToolExecutor({ registry }, { redactModelResults: true })`
return the safe output too. Honor byte limits on both paths. Hosts can use
`redactValue` from `@jini-ai/core` directly before recording values elsewhere.
Never infer secrets from environment or configuration. Require token boundaries
for exact values and PII field names for numeric PII. Preserve numeric credentials
under credential labels.

Test through a real executor, delegated bridge and replayed EventLog, including
opt-in, nested records, cycles, bigint, failing conversion, strings and benign
numbers. Independently supplied remote events, CLI echoes, native MCP tools
that bypass the executor, and tool inputs are separate sources. Redacting the
executor snapshot cannot sanitize independent copies supplied by those sources.

## Integration verification

Both `origin/codex/redaction-fixes` (8272cb10e) and `origin/main` (c7dd78fa4)
were already ancestors at integration. The sibling text policy masks embedded
credentials of six or more characters. Structured redaction requires whole
tokens regardless of length, leaving the transport error policy intact.

| Targeted Vitest coverage | Baseline passing | After passing |
| --- | ---: | ---: |
| Core redaction (6 files) | 340 | 342 |
| Daemon executor, bridge, media and trace (13 files) | 219 | 225 |
| Total | 559 | 567 |

The edited files were `redact.test.ts` (143 to 145) and
`delegated-tool-bridge.test.ts` (23 to 29). All five new bridge regressions
failed before executor wiring. The whole-token and numeric PII tests failed
before the core change. The environment test protects already-readable text.

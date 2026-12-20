# DR-004: Human UI resources stay outside model-visible tool results

Status: Accepted. Recorded 2026-10-02 and updated for the owner decision on 12-19.

## Context

A tool return value is read by the calling model. Flattening a structured resource into text can expose a confirmation secret even when its author intended the resource only for a human renderer.

## Decision

Preserve protocol content envelopes and deliver confidential UI resources through the host's event channel. Raw credentials and secrets stay out of model-visible inputs, results and approval payloads.

Spend, post, send and delete still present approval cards. In normal use, the tool waits for the owner's decision. Hosts can set `allowAgentSelfApproval: true` for isolated tests so an agent can discover a pending card and call the response path for its own action. The switch defaults to off. A valid agent reply to an owner approval with the switch off returns `ALLOW_AGENT_SELF_APPROVAL_DISABLED` and leaves the card pending. Each accepted decision records whether the agent or the human answered. Agent answers apply only to the current card and do not create remembered approvals.

Agents can read and change non-secret local-access, login and authentication settings through the same permission checks used for other settings. Hosts may configure an approval for a settings change. Credential entry and reveal continue through the host's secret-handling paths.

## Consequences

The host owns surface delivery, authenticated response routing, audit storage and exchange lifetime. The agent-facing response path carries a card ID and decision. For held calls, the response resolves the original call so the result reaches the conversation. With no configured response transport, protected calls fail closed.

## Source and local evidence

- [Approval proposal store](../../packages/core/src/approval.ts)
- [Agent Door approval registry](../../packages/agent-door/src/approvals.ts)
- [Local-access settings tools](../../packages/http-kit/src/local-access-settings.ts)
- [packages/mcp/src/server/tool-protocol.ts](../../packages/mcp/src/server/tool-protocol.ts).

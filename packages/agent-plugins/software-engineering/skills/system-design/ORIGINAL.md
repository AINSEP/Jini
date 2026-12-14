# Original Sources

This local skill adapts one LobeHub skill package and adds first-party design guidance for this toolkit.

## Source Package

`architecture-spec`
- LobeHub page: `https://lobehub.com/skills/rshankras-claude-code-apple-skills-architecture-spec`
- Marketplace package: `https://market.lobehub.com/api/v1/skills/rshankras-claude-code-apple-skills-architecture-spec/download`
- Upstream repository: `https://github.com/rshankras/claude-code-apple-skills` (MIT)
- Source emphasis: architecture-document structure and detailed Apple-platform technical spec guidance

## Adaptation Notes

- The root `SKILL.md` is general-purpose and pipeline-safe.
- Deep material is split into references instead of keeping a monolithic imported skill.
- Apple-platform assumptions from `architecture-spec` are isolated into `references/apple-platform-architecture.md`.
- The generic architecture-document shape is preserved in `references/architecture-spec-template.md`.
- `references/distributed-systems-decision-triggers.md` and `references/operational-depth-patterns.md` are first-party.
- Earlier versions also adapted the `system-architecture` package from yennanliu/CS_basics, which publishes no licence. Its two derived references (requirements and capacity, distributed-systems patterns) were removed in 0.4.3, and nothing from that package remains.

This is a derived toolkit skill, not a verbatim mirror of the marketplace package.

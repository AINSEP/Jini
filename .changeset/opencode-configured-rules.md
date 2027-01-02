---
"@jini-ai/agent-harness": patch
---

Apply the permission rules of the person's OpenCode configuration to every session.

- A tool, command or edit the configuration denies is refused in the main agent too, as it already was in subagents. This covers global rules, rules for the `build` agent, patterns, and chats saved by an earlier release.
- A one-word `permission` such as `"deny"` in one configuration file is kept when another file adds rules.
- Nothing new is asked. Deletes still reach `deleteApproval`, also when the configuration allows them.

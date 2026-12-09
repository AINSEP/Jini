# Jini command validation gap

Baseline `b6de5c2e1` skipped daemon pre-dispatch validation when Zod could not convert a published
JSON Schema. The inventory checked executable in-tree manifests, exported catalogs, and bound
catalog factories. The two rich-post entries reproduce the failure when a host supplies the
in-tree TipTap node schema under `bodyJson`. Application-owned schemas outside this repository
are not enumerable from Jini.

| Executable command ID | Schema owner | Old Zod failure |
| --- | --- | --- |
| `media_replace_file` | `packages/cms/src/media/site-import/agent-tools.ts` | Nonempty `not` in the URL vs local-file alternatives |
| `media_view_video` | `packages/cms/src/media/site/view-video-tool.ts` | Nonempty `not` disallows combining `at` and `every` |
| `library_save_attachment` | `packages/cms/src/media/site/library-save-attachment.ts` | Nonempty `not` constrains attachment-source alternatives |
| `plugins_install` | `packages/plugins/src/runtime/install-tool-catalog.ts` | Nonempty `not` in the shared installer source schema |
| `agent_plugins_install` | `packages/agent-plugins/src/site/tool-catalog.ts` | Nonempty `not` in the exclusive install sources |
| `agent_plugins_update` | `packages/agent-plugins/src/site/tool-catalog.ts` | Nonempty `not` in the shared update source schema |
| `menus_create_menu` | `packages/cms/src/navigation/agent-tools.ts` | Nested `#/$defs/navItem` reference not found |
| `menus_update_menu_tree` | `packages/cms/src/navigation/agent-tools.ts` | Nested `#/$defs/navItem` reference not found |
| `content_post_create` | `packages/cms/src/posts/agent-tools.ts` | Nested `#/$defs/blockNode` reference not found in the supplied TipTap schema |
| `content_post_update` | `packages/cms/src/posts/agent-tools.ts` | Nested `#/$defs/blockNode` reference not found in the supplied TipTap schema |
| `p_google_workspace__sheets_values_by_data_filter` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Nonempty `not` in filter alternatives |
| `p_google_workspace__sheets_tab_modify` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `if`/`then` conditional |
| `p_google_workspace__sheets_basic_filter` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `if`/`then` conditional |
| `p_google_workspace__sheets_filter_views` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `if`/`then` conditional |
| `p_google_workspace__sheets_named_ranges` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `if`/`then` conditional |
| `p_google_workspace__sheets_developer_metadata` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `if`/`then` conditional |
| `p_google_workspace__sheets_format` | `packages/agent-plugins/google-workspace/jini-agent-tools.json` | Unsupported `dependentRequired` |

The existing MCP JSON Schema validator now checks command examples and input in MCP, the stock
daemon, and app-bound command surfaces. A command cannot dispatch without a valid contract.
`assistant_ask_choice` also gets a validated public example and pre-dispatch checks. It was not
one of the converter exceptions. The prior gate skipped it because it also has a private callback
schema. Private callbacks and schema-less dedicated HTTP operations keep their trusted paths.

## Review follow-up

Three assumptions from the initial gap branch changed after review. For each one, the original
wording comes first.

- This pinned declaration uses a generated connectionRef. Google Workspace now authors a
  validated `account_info` example, so the manifest conformance test needs no exclusion.
- A registration with no published input schema is not a model command. Trusted internal
  callers can still use its existing policy, invocation schema and handler contract. The trusted
  half still applies. The public gateway now gives those registrations a closed zero-argument contract.
- Check examples lazily against the final scoped schema, not the wider registry schema. The final
  scoped schema still owns its example. That check now happens once when the catalog is captured.

### 0.7.11 admission changes

The prior app adapter described `admit` as an optional preflight veto if discoverability and
permission to invoke differ. No effects. Admission remains effect-free, but 0.7.11 applies the same
decision to discovery and execution to prevent schema disclosure.

The original terminal test explained its two outcomes this way: 403 TOOL_OPERATION_DENIED is the
deny-by-default ToolPolicy answering — a different, and correct, outcome from the disabled case
above (400 BAD_REQUEST for an unregistered tool). The distinction is the whole design: capability *existence*
is a composition decision, capability *use* is a policy decision. The new host-only
default hides registration from models, while an explicit model opt-in still leaves the policy in
force and trusted HTTP routes unchanged.

### 0.7.11 publication review

The first release candidate documented this split in example generation:

A candidate is public only if the value as serialized satisfies the caller's schema. Safe generation fills
ordinary required fields only, never inventing money, URLs or IDs. Explicit schema values are allowed.
The default legacy mode preserves the older behavior for existing adapters.

The safe generator is now the only generator. Stock registries use authored examples in the cases
where generation would need to invent a consequential value.

The initial scoped catalog also recorded this search rationale:

Rank before projecting. Ask for the whole candidate set so denied high-ranked rows cannot
consume the visible limit. Search text, vendor metadata and injected descriptions stay private.

The projection keeps that ranking and privacy behavior, but grows the ranked window only if the
admitted results so far do not fill the limit.

### Follow-up after the 0.7.11 release candidate

Align discoverability with execution for registered schema-less commands. `GET /api/tools/:id`
currently returns a schema-less entry without `inputSchema` from
`packages/daemon/src/http/tool-catalog.ts`, while the model gateway executes that registration
against `EMPTY_COMMAND_INPUT_SCHEMA` (`additionalProperties: false`). Describe should show the
same closed zero-argument schema for executable registrations. Catalog-only informational entries
should stay schema-less. This is a follow-up, not a runtime change for this release candidate.

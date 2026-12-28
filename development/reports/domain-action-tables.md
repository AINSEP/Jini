# Proposal for domain action tables

Each domain owns a table of actions. A row binds a stable action ID, input schema, effect classification, and domain command. A command takes validated input and a server-derived actor. Its service owns the authorization decision and writes any revision or audit record. Existing commands that already enforce authorization retain that enforcement.

The route and assistant adapters bind to the same table. Each adapter declares the actions it exposes so moving a command into a table does not expand access.

| Adapter | Supplies | Returns |
| --- | --- | --- |
| Admin HTTP | Actor from the authenticated request, validated route parameters and body | Existing HTTP status, headers, and response body |
| Assistant | Actor from the bound run, validated tool input, and any approval required for the effect | Model-safe result or a visible approval card |

Keep transport metadata near its projection. An HTTP route still owns its method and path. The tool still owns its public name and description. Preserve existing identifiers and response formats when migrating a row. Keep the independent effect assertion in the assistant registration path so a conflicting table declaration fails registration. A deletion executes only after the approval shown for that call has been granted.

Vendor selection belongs inside the domain command through a category port. A category adapter implements the operations the domain needs and receives host-scoped credentials. The vendor's transport, identifiers, and error details stay behind that port. If a configured provider cannot perform an action, return a domain-level unavailable result.

Start with a read action that already has both transports. Check that the route and tool resolve the same domain command and that unauthorized callers still get their existing refusal. Then migrate one write with revision checks and test the actor, conflict handling, and assistant approval through both entry points. Migrate the rest of that domain after the two paths agree on authorization and state transitions. Inline registrations in other domains can move independently.

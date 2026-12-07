---
name: "orc-bash"
description: "Decide whether a feature benefits from the Orc-BASH separation of orchestration, business logic, API access, state, and lifecycle hooks."
---

# Orc-BASH architecture slot

Use this slot when several surfaces share business rules but differ in how they present data or trigger effects. It is an optional specialization of the `hexagonal-architecture` skill, not a default folder structure.

- **Orchestration** owns composition. It receives ports and wires the feature without constructing infrastructure.
- **Business logic** owns decisions and transformations. It needs neither transport nor view state.
- **API access** owns transport. Map external data at the boundary and return typed results.
- **State** owns persistence or shared feature state behind an explicit interface. It does not reach into the presentation or API layer.
- **Hooks** are lifecycle entrypoints where the platform has them. They coordinate effects through injected ports and expose a stable result to the presentation.

Pass data first, then functions, then objects when their identity or lifecycle matters. Keep one owner per dependency and make error states explicit. Separate persistent failures that need user action from transient notifications.

Test decisions without booting the presentation or transport. Exercise composition once with fake ports to prove the chosen state and error handling are observable. For a small one-off feature, a function plus a transport port is usually enough.

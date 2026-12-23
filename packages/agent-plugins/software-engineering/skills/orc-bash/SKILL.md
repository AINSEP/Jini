---
name: "orc-bash"
description: "The Orc-BASH separation of orchestration, business logic, API access, state, and lifecycle hooks. Required for every feature in web and phone apps built with component UIs and lifecycle hooks; a design option elsewhere."
---

# Orc-BASH architecture

Orc-BASH is a specialization of the `hexagonal-architecture` skill.

It is required for web and phone apps built with component UIs and lifecycle hooks: every feature uses it, and it is not scored against other internal structures. Other front ends (template or directive based frameworks) and backend code follow their own guidance; they may borrow the separation where it helps.

- **Orchestration** owns composition. It receives ports and wires the feature without constructing infrastructure.
- **Business logic** owns decisions and transformations. It needs neither transport nor view state.
- **API access** owns transport. Map external data at the boundary and return typed results.
- **State** owns persistence or shared feature state behind an explicit interface. It does not reach into the presentation or API layer.
- **Hooks** are lifecycle entrypoints where the platform has them. They coordinate effects through injected ports and expose a stable result to the presentation.

## Layout

Each feature lives once, in `core/<feature>/`: `logic`, `api`, `state`, `orchestrator` and `hooks` (a file each, or a folder when a layer grows), plus shared types. Web and phone apps share the hooks.

The web and phone folders (the faces) hold only screens, routes, navigation, config and platform-only adapters such as haptics or browser storage, plus features that exist on only one face. Those features use the same layers.

- A feature has files only for the layers it really has: no transport means no api file. A simple feature is small, not exempt. Create no empty placeholder files.
- In an existing app, new features follow this layout and existing code moves when its feature is reworked. Never restructure a whole existing app unasked.

Pass data first, then functions, then objects when their identity or lifecycle matters. Keep one owner per dependency and make error states explicit. Separate persistent failures that need user action from transient notifications.

Test decisions without booting the presentation or transport. Exercise composition once with fake ports to prove the chosen state and error handling are observable.

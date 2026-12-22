# Feature Drop-In Template

The one layout for every feature in a React or Expo app. `core/` holds features; the web and phone folders (faces) hold presentation and platform wiring.

## Template Structure

```text
core/<feature>/
├── types.ts                   # shared contracts; the only cross-layer import
├── logic.ts                   # pure rules and transformations, no React
├── api.ts                     # transport, maps external data at the boundary
├── state/                     # a folder once the layer grows
│   ├── <Feature>StatePort.ts
│   ├── <feature>Store.ts
│   └── <Feature>StateAdapter.ts
├── orchestrator.ts            # wires logic, api, state and hooks
├── hooks.ts                   # React lifecycle, dependencies injected
└── logic.test.ts              # tests sit next to what they test

<web>/                         # web face
├── routes and screens         # screens call the feature's orchestrator
├── navigation, config
├── adapters/                  # browser-only ports, e.g. storage
└── <feature>/                 # only for features that exist on web alone

<phone>/                       # phone face
├── routes and screens
├── navigation, config
├── adapters/                  # device-only ports, e.g. haptics
└── <feature>/                 # only for features that exist on phone alone
```

A single-face app has the same `core/` and one face.

## Size the Files to the Feature

Create a file only for a layer the feature has. No empty placeholders.

| Feature | Files |
|---|---|
| Format and validate a value | `logic.ts`, `types.ts` |
| Local toggle shared by both faces | `hooks.ts` |
| Load and show a list | `types.ts`, `api.ts`, `hooks.ts`, `orchestrator.ts` |
| Shared, editable domain data | all layers |

## Feature Boundary Contract

- `logic`, `api` and `state` import from `types` only, never from each other.
- `hooks` receive dependencies through a typed `deps` contract.
- `orchestrator` receives ports (including face adapters) and constructs no infrastructure.
- Screens use the orchestrator, or the feature's only layer when there is nothing to wire.
- One feature never imports another feature's internals.

## Existing Apps

New features use this layout. Move existing code when its feature is reworked, not before. Never restructure a whole app unasked.

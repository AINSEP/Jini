---
name: expo-project-structure
description: Folder structure for an Expo app. Use when scaffolding or laying out an Expo project with Expo Router, or deciding where a file should live. Features use Orc-BASH; never restructure an existing app unasked.
license: MIT
---

# Expo Project Structure

A skeleton for an Expo app. Features are structured with Orc-BASH (below); this skill places everything else.

**Existing apps:** follow the layout already there and never restructure a whole app unasked. New features still use Orc-BASH, and existing feature code moves when its feature is reworked.

The whole layout:

```
├── assets/
├── public/                       # static web files stay at the repo root
├── scripts/
├── core/<feature>/               # every feature, shared by web and phone
├── src/
│   ├── app/                       # Expo Router routes ONLY — every file is a route
│   │   ├── api/                   #   server API routes, grouped here
│   │   │   ├── user+api.ts
│   │   │   └── settings+api.ts
│   │   ├── _layout.tsx
│   │   ├── _layout.web.tsx         #   platform-specific layout
│   │   ├── index.tsx
│   │   └── settings.tsx
│   ├── components/                 # generic, feature-free UI only: button, card
│   │   ├── bar-chart.tsx
│   │   ├── bar-chart.web.tsx        #   platform-specific variant
│   │   └── button.tsx
│   ├── screens/                    # screen bodies that route files render
│   │   ├── home/
│   │   │   ├── card.tsx            #   used only by Home — not shared
│   │   │   └── index.tsx           #   rendered by src/app/index.tsx
│   │   └── settings.tsx
│   ├── adapters/                   # platform-only ports: haptics, storage
│   ├── server/                     # server-only helpers used by app/api
│   │   ├── auth.ts
│   │   └── db.ts
│   ├── constants.ts
│   └── theme.ts
├── app.json
├── eas.json
└── package.json
```

## `src/` and `src/app`

Keep app code under `src/` to separate it from config files. Expo Router supports both `app/` and `src/app/` out of the box. If both exist, only `src/app/` is used; the root `app/` is ignored. The default template aliases `@/*` to `./src/*` in `tsconfig.json`.

`src/app` is **routes-only**: every file there becomes a route, so nothing else belongs in it. Everything below lives in sibling folders.

## components/ — generic UI

Generic, feature-free UI (button, card, table) with one named export each. Nothing that knows about a feature goes here. Name files in **kebab-case** (`bar-chart.tsx`), matching the default `create-expo-app` template. When a component grows, give it its own folder with the root in `index.tsx` and **colocate** its private sub-components beside it — the import path (`@/components/table`) stays unchanged.

## screens/ — screen bodies

Because `app/` files must be routes, complex screen UI that isn't reused has no home there. Once a screen grows big enough to need breaking out to separate components, put it in `screens/` and let each route just render its screen:

```tsx
import { Home } from "@/screens/home";

export default function HomeScreen() {
  // route-specific concerns only — e.g. read url params here
  return <Home />;
}
```

**Colocate** a screen's private components inside its folder, either beside `index.tsx` as `screens/home/card.tsx` or nested as `screens/home/components/card.tsx`. Both shapes are fine. A bonus: the same screen can render under multiple routes.

## core/ — features (Orc-BASH)

Every feature lives once in `core/<feature>/`, with `logic`, `api`, `state`, `orchestrator` and `hooks` (a file each, or a folder when a layer grows) plus shared types. Only add files for layers the feature has: no transport means no `api` file. A simple feature is small, not exempt. The `frontend-react-orcbash` skill in the `react` plugin (when that plugin is enabled) has the layer contracts; the `orc-bash` skill in the `software-engineering` plugin (when that plugin is enabled) has the neutral version.

Interfaces that several features share (storage, navigation, HTTP) go in a top-level `core/ports.ts`; an interface only one feature uses stays in that feature's folder. `core/ports.ts` holds interfaces only, no implementations.

## The phone face

The app folder is the phone face: routes (`src/app`), screens, navigation, config, server routes, platform-only adapters and platform-specific files. A feature that exists only on phone may live here, in its own folder with the same layers. Shared hooks live in `core/`, so there is no app-wide `hooks/` or `utils/` folder for feature code.

```text
src/app/(account)/orders/[id].tsx   # reads the route param
src/screens/orders/index.tsx        # receives orderId, calls the orchestrator
core/orders/types.ts
core/orders/api.ts                  # maps transport data into order types
core/orders/logic.ts                # pure decisions and transformations
core/orders/hooks.ts                # lifecycle, dependencies injected
core/orders/orchestrator.ts         # wires the above, exposes UI state and retry
core/orders/logic.test.ts
```

Make sure the app's bundler and TypeScript config can resolve `core/` (path alias, or a workspace package when web and phone are separate apps).

Expo Router still discovers routes, layouts, route groups, dynamic segments, and `+api` handlers from the current `app/` or `src/app/` tree. Keep route files there and import feature code into them.

## server/ + app/api/ — separate server code

Appending `+api` to a file in `app/` makes it a server **API route**. Server code is different from frontend code — it runs in a Node-like server environment (deployed with EAS Hosting or on [third-party services](https://docs.expo.dev/router/web/api-routes/#hosting-on-third-party-services)) and can read secret env vars (`process.env.X`, not just `EXPO_PUBLIC_*`). Keep it apart:

- Group all routes under `app/api/` → `/api/user`, `/api/settings`. This colocates them and avoids collisions (e.g. a `/user` screen and a `/user` route).
- Put shared server-only helpers in `src/server/`.
- Consider ESLint rules that fence `+api` files and `server/` off from frontend-only checks.

## Platform-specific code

Small differences: use `Platform.select` / `Platform.OS`. For larger ones, split into platform files instead of inline `if/else` — `bar-chart.tsx` + `bar-chart.web.tsx`, imported extension-free (`@/components/bar-chart`); Metro picks the right file per target.

- Props must be identical across variants.
- A default file (no platform extension) is always required — make it a no-op if the component is single-platform.
- Supported extensions: `.ios`, `.android`, `.native`, `.web`.

## Colocate styles and tests

- **Styles:** keep the `StyleSheet.create({ ... })` object at the bottom of the component file rather than in a separate `.styles` file.
- **Tests:** put `logic.test.ts` next to `logic.ts` (preferred over a separate `__tests__/` folder) so tested files are obvious at a glance.

## AI and config files

Agent instructions live at the repo root — `AGENTS.md` / `CLAUDE.md`, with project skills under `.claude/`. Other config and assets stay outside `src/`: `app.json` / `app.config.ts`, `eas.json`, `package.json`, `assets/`, and `scripts/`. The `public/` folder also stays at the repo root, even when routes live in `src/app/`.

---

Based on [Expo app folder structure best practices](https://expo.dev/blog/expo-app-folder-structure-best-practices) by Kadi Kraman. For `src/` precedence and alias mechanics, see the [Expo docs](https://docs.expo.dev/router/reference/src-directory/).

## Submitting Feedback
If this skill has an error, or misleading or outdated information, tell the user and offer to report it to Expo. A report is optional, and the user decides. Do not send a report before the user agrees.
The `feedback` command of the agent CLI sends a report. Its `--help` lists the categories (`skills` with the subject "expo-project-structure", `agent-cli` for a problem with the agent CLI, `evals` when an agent repeatedly fails at an Expo task) and the data that a report sends. Show the user the message, and tell the user that the report also carries project and environment details. If you cannot ask the user, put the command with your message in your final summary, so the user can send it. Do not include secrets or personal data.

# Changelog

## 0.4.5

- Orc-BASH is now required for web and phone apps built with component UIs, with one layout (`core/<feature>/`).

## 0.4.4

- Document how to run the shared static checks on generated application source.

## 0.4.3

- `system-design` no longer carries the requirements-and-capacity and distributed-systems-patterns references, which were adapted from yennanliu/CS_basics (no licence). Its workflow, decision triggers, operational depth patterns, architecture-spec template and Apple-platform reference remain.

## 0.4.2

- `spec-writing` refers to the architecture command as `/architect` (formerly `/plan`).

## 0.4.1

- `systematic-debugging` now requires a 5 Whys chain to a structural root cause, with evidence and the owning layer, before any bug fix; `role-code-inspection` rejects bug-fix diffs without it.

## 0.4.0

- Kept general engineering, specs, reuse checks, architecture, the portable Orc-BASH slot, testing, review, debugging, security, and documentation.
- Moved web frontend architecture, React implementation, theming, and SEO to `react`.
- Moved all pinned Expo/EAS and Vercel native skills to standalone `expo-rn`.
- Moved Taste and Impeccable to opt-in `design-taste`.
- Moved database, operations, and application-AI guidance to `database`, `operations`, and `ai-engineering` respectively.
- Use the existing UI/UX and shadcn-ui plugins for those skills. Removed the project-only observability skill and redundant search visibility role.

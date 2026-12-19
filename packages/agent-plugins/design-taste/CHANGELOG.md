# Changelog

## 0.3.0

- Update `impeccable` from 4.13.1 to 4.13.8, the latest release upstream marks stable (pre-releases 4.13.9–4.13.11 are skipped). Upstream removed `reference/foundations.md` and reworked the helper scripts; the bundled skill shrinks by about 58 KB.
- The `impeccable` helper may now offer to install its design hooks into Codex. It asks before running the pinned `npx` command.

## 0.2.0

- Add `nano-banana-parallax` (Apache-2.0, pinned from google-gemini/demolab) to the Execution group: a scroll-driven 2.5D parallax site workflow that needs a Gemini API key for 4K layer generation.
- Shipped unmodified. Before using it, note that setup runs `npm install` and a Playwright Chromium download inside the skill folder; image prompts and `--ref` files are sent to the Gemini API using whichever key and endpoint settings are in your environment; and the QA step should use a preview server bound to `127.0.0.1` serving only the built site.

## 0.1.0

- Initial portable plugin. Use this opinionated aesthetic layer only when the user explicitly asks for a style or taste direction.

---
"@jini-ai/canvas": minor
---

Add the optional browser adapter `createBrowserSvg` for revision-pinned, offline **Screen snapshot SVG** downloads. Bind it as `render.renderSvg` alongside the existing PNG/PDF method and artifact output, reusing the pinned offline document resolver from `createBrowserMeasure`. Drawing export remains separately labeled **Drawing SVG**.

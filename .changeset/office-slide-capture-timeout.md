---
"@jini-ai/office": minor
---

`createElectronSlideCapture` limits each load, screenshot, print and text read to 30 seconds by default (`timeoutMs` to change it). A step that runs out of time closes the capture window and fails the export with the step and slide number.

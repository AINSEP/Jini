Spec ID: SPEC-JINI-ARTIFACTS-UI
Version: 3.0.0
Last Edited: 2026-12-01
Hash: sha256:411a194086a81aa6bb927a31b175f49ebf55fb29bd77cb86625db1b50af5b964
spec_mode: reverse_spec

# UI contract: @jini-ai/artifacts

This package is headless. Manifests describe renderer/export intent and validation returns explicit outcomes; no artifact renderer, publish button, preview or stylesheet is included. The host selects renderers, displays validation refusals, and owns any approval workflow. Manifest membership and lexical path checks do not provide execution isolation.

Public data and wiring: [API](api.spec.md). Outcomes: [errors](errors.spec.md). Lifecycle: [state](state.spec.md). Runtime behavior: [behavior](behavior.spec.md). No UI/runtime checks were executed.

# Generated application checks

Use `checkGeneratedApp` from `@jini-ai/devops/generated-app-checks` to inspect generated JavaScript and TypeScript before preview or publication. Pass an object whose keys are relative source paths and whose values are file contents. Run each browser or native surface separately with its shared source files. Use `{ browser: true }` for the browser surface.

Stage source without symlinks and run the check in a worker or process with time and memory limits. The checker uses an in-memory TypeScript program and a fixed lint configuration. It reports local type errors, complexity, long functions, debugger statements, positional exported arguments and import cycles. It returns source paths, line numbers, rule IDs and severities. Block on `ok: false` or an incomplete check.

Install the optional Oxlint peer and use `checkGeneratedAppWithOxlint` from `@jini-ai/devops/generated-app-checks/oxlint` to apply the shared correctness rules as well.

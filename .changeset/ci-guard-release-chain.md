---
'@jini-ai/devops': patch
---

`jini-host-checks ci-workflow` no longer asks release build steps to run after a failure. Mark a build, signing,
packaging or checksum step with `# ci-release-chain: <reason>`; the mark is refused on a step that runs tests, lint
or type checks, and in a job that ships nothing. `flyctl deploy` and `fly deploy` count as releases. Setting package
manager config, creating a test database and `&&` inside a shell condition are no longer reported.

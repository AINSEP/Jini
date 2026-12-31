---
name: expo-build
description: Send native builds to EAS Build first and handle typed capacity refusals on a local Mac.
---

# Native build routing

Use this policy for every native build, including development clients and simulator artifacts. It takes precedence over local build examples in other guides. Keep the project, platform, profile and revision the same across attempts.

1. Check upload exclusions and the selected build profile. Submit to EAS Build in the cloud first with `eas build --platform <platform> --profile <profile>`.
2. If the service accepts the build, follow that job. A queued or delayed job counts as accepted. Return the artifact or surface the job's original failure.
3. Only a typed refusal of the submission for rate limiting, exhausted quota or a queue limit qualifies for one local retry. Never infer this from message text, exit status, a timeout or a generic HTTP failure. If the client supplies no typed reason, show the original error.
4. On a Mac with the local toolchain, run the same build once with `--local` after a qualifying refusal. With no local Mac available, surface the original refusal. Propagate any local failure as received.

When integrating a client, use `build.mjs`. Map only documented structured submission refusals to `BuildRefusal` and pass the original error as its cause. Keep waiting for an accepted job outside the submission callback.

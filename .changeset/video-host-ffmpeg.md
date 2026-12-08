---
"@jini-ai/video": minor
"@jini-ai/cms": minor
"@jini-ai/agent-plugins": minor
"@jini-ai/core": patch
---

Move the FFmpeg frame, codec-probe and conversion adapters to `@jini-ai/video/node`. Hosts bind the same media ports and keep their own preview limits. Update host imports from `@jini-ai/cms/media/node` and `@jini-ai/agent-plugins/ffmpeg-transcode/adapter` to the new Node entry. The adapter accepts host binary paths, supports web and proxy profiles, selects an available H.264 encoder, and stops a canceled or timed-out Windows child directly. FFmpeg and FFprobe still come from the host.

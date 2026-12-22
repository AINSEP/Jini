---
"@jini-ai/daemon": patch
---

A live chat no longer restarts its agent process when a message carries an image. Each chat has one attachment folder, granted on every turn, and a turn's images are copied into it. The copies are removed when the turn ends, or when the process stops for the turn that started it. No chat is granted another chat's folder.

The shared parent folder is removed by `closeLiveChats({ shutdown: true })`, and folders left by processes that ended without it are swept when the next executor with live chat starts.

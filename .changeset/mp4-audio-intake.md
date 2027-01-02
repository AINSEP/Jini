---
"@jini-ai/cms": patch
---

Accept audio in an MP4 container as `audio/mp4`. A file is audio when its main brand is `M4A `, `M4B ` or `M4P `, or when it lists `M4A ` as a compatible brand and its track list has sound and no picture track. A video, and a file whose track list cannot be read, is still `video/mp4`, and a video declared as audio is still refused.

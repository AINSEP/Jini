---
"@jini-ai/observability": patch
"@jini-ai/chat": patch
---

Keep ordinary text such as “Training session: 5 sets” and “session: morning” readable in chat history and page messages. A bare session label triggers masking for token-shaped values of at least 16 characters that contain both letters and digits. Explicit credential labels, quoted session keys, and cookie headers retain their existing masking.

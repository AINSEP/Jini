---
---

The release publish step now waits up to 10 minutes for npm to show a version it has just accepted, checks all missing versions together, and names them if time runs out. A brief registry error no longer ends the wait.

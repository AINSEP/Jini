---
"@jini-ai/canvas": minor
---

Add the headless vector item and path operation contracts. Vector paths retain closed contours,
fill rules and solid paint in existing snapshots and checkpoints. Vectors and sketch marks each
have an independent 250-item limit. Consumers can narrow board items by `kind === 'vector'` to
read path data. Existing stored items require no migration.

# Exact merge candidate check

One coordinator owns promotion. Create a two-parent merge commit with current remote main as the first parent and the reviewed change as the second. Push it to a fresh branch under `merge-candidate/`. Keep the branch as evidence. Use the full candidate SHA and its full first parent in the following commands.

```sh
gh workflow run ci.yml --ref "$branch" -f base="$first_parent"
gh workflow run release-candidate.yml --ref "$branch"
```

After both workflows complete, run the check immediately before a normal fast-forward push. Stop on any error. Never push a different revision, reuse an old check after a pause, or override a rejected push.

```sh
node scripts/verify-candidate.mjs "$branch" "$candidate" &&
  git push origin "$candidate:refs/heads/main"
```

The verifier is read-only. It checks both origin URLs, live refs, the actual commit parents and the newest exact attempts for both workflows. It rejects truncated API results. Manual dispatch omits the three reporting jobs. CI must show the first-parent validation step and all three blocking jobs. RC must show all four workspace shards, the full suite and the packaging gate.

This coordinator check cannot enforce server policy. An ordinary fast-forward push can still succeed if another writer moves main onto an ancestor through the second parent after the last read. Keep a single promoter. Rebuild and recheck if main moves. Ordinary development branches retain their existing manual base selection. Publishing uses the existing release workflow on the verified commit.

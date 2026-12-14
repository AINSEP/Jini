---
name: database
description: Design relational schemas, PostgreSQL queries and migrations, and engineer Supabase-backed application data.
---

# Database engineering

Use when the task changes data shape, ownership, migrations, query performance, or durable storage. Keep engineering guidance separate from live access through an optional database connector.

## Route the work

- Data foundations: model, query, index and migrate — `sql-data-modeling`, `postgresql`, `data-engineering`, `role-database`
- Supabase engineering: platform features and database performance — `supabase-engineering`, `supabase-upstream`, `supabase-postgres-best-practices`

Name invariants and access boundaries first. Validate migrations against representative data and review recovery before destructive changes.

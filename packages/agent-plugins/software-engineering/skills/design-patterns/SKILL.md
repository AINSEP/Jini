---
name: "design-patterns"
description: "Use when selecting or implementing architecture patterns including hexagonal, clean architecture, CQRS, event sourcing, event-driven, microservices, resilience, DDD tactical patterns, multi-tenant, caching, repository pattern, and more — each with TypeScript examples, tradeoffs, and when-to-use guidance."
metadata:
  "last_updated": "2026-03-05"
  "version": "1.0.0"
---

# Design Patterns Library

19+ production architecture patterns with TypeScript examples, tradeoffs, testing guidance, and failure modes. Load the specific pattern file(s) relevant to the current decision — do not load all at once.

For active ports-and-adapters implementation guidance across non-React stacks, prefer loading the `hexagonal-architecture` skill alongside the reference material.

## Default Product Heuristic

For most long-lived products:

- start with a modular monolith as the macro shape,
- organize work by vertical slices or strongly owned modules,
- apply hexagonal boundaries only where external I/O isolation or business-critical logic actually benefits from ports and adapters.

Do not default the entire codebase to full ports-and-adapters ceremony if the work is simple CRUD, scripting, or otherwise low-complexity.

## Pattern Selection Decision Guide

| Situation | Load |
|---|---|
| Greenfield product, small team | the `design-patterns` skill |
| Complex domain logic, long-lived product | the `design-patterns` skill or `hexagonal-architecture.md` |
| Multiple I/O channels (HTTP + CLI + events) | the `design-patterns` skill |
| Feature teams, autonomous delivery | the `design-patterns` skill |
| Asymmetric read/write workloads | the `design-patterns` skill |
| Audit trail, financial, compliance | the `design-patterns` skill (pair with CQRS) |
| Async cross-service side effects | the `design-patterns` skill |
| Multi-service business transactions | the `design-patterns` skill (Saga) |
| Reliable event publishing | the `design-patterns` skill (Outbox) |
| Independent team deployment at scale | the `design-patterns` skill |
| Migrating a legacy system | the `design-patterns` skill |
| Multiple client types (mobile, web, API) | the `design-patterns` skill (BFF) |
| Centralized auth, rate limiting at edge | the `design-patterns` skill (API Gateway) |
| Preventing cascade failures | the `design-patterns` skill |
| Bursty traffic, ops-light team | the `design-patterns` skill |
| Offline batch / ML pipelines | the `design-patterns` skill |
| Simple CRUD, familiar team structure | the `design-patterns` skill |
| Domain layer needs data access without DB coupling | the `design-patterns` skill |
| Modeling complex domain with entities, aggregates, value objects | the `design-patterns` skill |
| SaaS product with multiple isolated customers | the `design-patterns` skill |
| Read-heavy workloads, expensive repeated queries, latency reduction | the `design-patterns` skill |

## Common Pattern Combinations

**Event-driven modular monolith** (recommended starting point for most products):
`modular-monolith` + `event-driven-architecture` + `reliability-patterns` (Outbox)

**Audit-ready enterprise system**:
`clean-architecture` + `cqrs` + `event-sourcing`

**High-scale distributed system**:
`microservices` + `event-driven-architecture` + `reliability-patterns` + `resilience-patterns` + `api-patterns`

**Legacy migration path**:
`strangler-fig` → `modular-monolith` → `microservices` (if needed)

## All Pattern Files

See the `design-patterns` skill for the full set.

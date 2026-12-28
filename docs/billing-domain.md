# Service billing domain

The service owns subscription, entitlement, usage and invoice policy. Reuse the shared [commerce kernel](../packages/commerce/README.md) for payment processing and settlement where its capabilities fit. Keep provider-specific behavior behind the provider boundary and keep tenant billing records separate from merchant catalog and order records.

| Record | Identity and purpose |
| --- | --- |
| Billing account | Tenant-scoped account with currency and provider-account reference. Every billing write resolves this scope from authenticated context. |
| Plan version | Immutable published terms with billing interval, currency, prices, entitlement grants, quota windows and overage policies. A new offer creates a new version. |
| Subscription | Billing account, pinned plan version, state, and effective start and end. Store effective-dated transitions and preserve the terms for prior periods. |
| Entitlement | Named capability or limit derived from the effective subscription and any scoped, expiring override. Enforce it where the service actually performs the operation. |
| Usage event | Account, meter, stable producer event ID, occurrence time, and quantity in a fixed meter unit. Corrections reference the original event. |
| Invoice | Account, currency, billing period, state, and line snapshots with quantities, unit prices, totals and source references. Drafts can be recalculated. Finalized invoices receive adjustments with separate references. |

## Quotas and overages

Use UTC half-open billing windows. Meter definitions declare units, aggregation, and the source of billable events. Use integer minor units for money with an explicit rounding policy when rating fractional units. Pin plan versions and rates to effective time so rerating the same period produces the same lines.

Default to a hard cap for a metered limit. Reserve quota atomically at admission and convert the reservation to usage on a confirmed operation, or release on cancellation. Expire abandoned reservations only after checking operation state. Use atomic increments or an equivalent concurrency guard. A duplicate event with the same payload reuses its original accounting result. A duplicate ID with different data goes to reconciliation.

Allow overages only for plans with configured rates and explicit account consent. Show rate and usage at the point of enrollment and expose running totals. Turning on overages affects future usage from its effective time. A late event after finalization is an adjustment with a reference to its original period.

## Invoices and reconciliation

Create recurring line items and usage charges from the pinned terms and meter rollups. Keep invoice and payment state separate. Project signed provider events idempotently after verifying account, mode, currency and amount. Treat delivery order as independent of provider state order. Check provider state if a response is ambiguous before retrying a payment write.

Reconcile on a recurring schedule and at close. Compare event totals with rollups, rated lines with the finalized invoice, and invoice balances with provider settlement and refunds. Persist the checkpoint, discrepancy type, source references, owner and resolution. Replay source events or use recorded adjustments to correct discrepancies while preserving the original invoice and audit trail.

## Launch decisions

The service owner supplies plan terms, prices, billable meters, consent copy, payment provider, and tax and invoice requirements. Test duplicated and delayed usage, concurrent quota admission, plan transitions, failed settlements, and adjustments in a provider sandbox before opening live billing.

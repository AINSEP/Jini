# Shared mail adapter adoption

Keep provider transport in its plugin and compose the delivery policy in the
host. Before switching any caller, inventory sender selection, purpose,
workspace, idempotency key, attachment support, and retry semantics. Map
callers to the core mail ports and use the same persisted delivery ledger and
suppression store across old and new paths during a staged cutover.

| Area | Shared implementation | Cutover evidence |
| --- | --- | --- |
| Readiness | `DeliveryReadinessPolicy` and `wrapMailerWithPurposeGate` | Every purpose uses the intended configured sender and local behavior. |
| Delivery | `createMailDeliveryPolicy` and the SQL ledger and suppression repositories | Concurrent retry sends once, payload conflict is refused, and unknown acceptance follows the purpose's resend policy. |
| Unsubscribe | Bulk delivery requires both one-click headers | Host generates valid headers and handles the unsubscribe request. A subsequent bulk send is refused, and transactional delivery follows its own suppression scope. |
| Limits | Lane limiter and `MAIL_RATE_LIMITED` | Configure host quotas and verify local exhaustion and provider throttling both defer with the correct retry hint. Verify aggregate enforcement if multiple workers deliver concurrently. |
| Feedback | Shared feedback route, source registry, and SQL inbox | Provider verification precedes processing. Duplicate callbacks are harmless, and bounces and complaints reach the same suppression store used by sends. |
| SES authentication | Shared `signSigV4` primitive | Compare the exact SES method, URL, headers and body against known request fixtures, including temporary credentials and the regional endpoint. Verify live acceptance with authorized credentials before retiring the sender. |

Run policy and feedback parity tests with injected transports first. Verify
each provider with a controlled recipient before routing production traffic
through the shared policy. Compare outcomes and suppression records without
sending duplicate messages. Retire an adapter only after its callers have
moved, pending retries and callbacks still resolve, and the fallback has been
exercised.

The shared SQL repository suite exercises verified feedback through the same
suppression port used at send time, including duplicate callbacks. The shared
signing suite includes a regional SES v2 request fixture generated with the AWS
SDK signer. Repeat those checks through each host's actual transport and
feedback parser during cutover.

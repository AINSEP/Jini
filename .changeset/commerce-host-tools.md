---
"@jini-ai/commerce": patch
---

The commerce host module now registers its agent tools (`toolRegistrations({ authorize, askHuman })`)
and reports the orders an operator must look at (`runtime.status().needsAttention`).
`commerceToolContribution` declares their risk and approval metadata, and
`describeResolutionApproval` builds the card a person approves before a payment outcome is recorded.

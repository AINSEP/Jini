# A/B experimentation

An experiment compares the current experience (A) with a proposed change (B).
Every experiment starts disabled. The host owns the configuration, assignment
store, consent decision, and pause switch. Use the existing product analytics
port for measurement and its consent guard for identified telemetry.

## Register an experiment

Before enabling enrollment, record the following in a versioned definition.

| Field | Required decision |
| --- | --- |
| Identifier and revision | Unique experiment key and immutable revision for analysis and assignment |
| Hypothesis | Expected change, affected population, and minimum worthwhile effect |
| Eligibility and unit | Eligibility predicate and one stable assignment unit, usually a user or workspace |
| Allocation | Share of eligible units enrolled and the A/B split within that share |
| Primary metric | One outcome with a fixed denominator, measurement window, and direction of improvement |
| Guardrails | Error, latency, and other feature-specific metrics, each with a threshold, window, and minimum observation count |
| Analysis plan | Sample size, minimum duration, maximum duration, and decision rule |
| Ownership | Who can enable, pause, or conclude enrollment and how to restore the baseline |

Default to a 50/50 split within the enrolled population. Set the enrollment
share explicitly according to the risk of the change. Use a workspace unit if
members share the feature state. Define overlapping experiments as mutually
exclusive when they can change the same decision or outcome.

## Assign and measure

1. Check the switch, eligibility, and the host's data-use policy before
   enrolling. Serve A if enrollment is unavailable or eligibility is unknown.
   Keep this fallback outside the experiment cohort.
2. Persist the assignment atomically under the experiment revision and opaque
   unit identifier. Derive enrollment and arm from independent, stable buckets
   of the revision and unit key. Concurrent requests must resolve to the same
   arm. Keep the split and eligibility rules frozen during a revision.
3. Record exposure only after the assigned experience is delivered. Deduplicate
   exposure by revision and unit. Retain assignment independently so assigned
   units can be the denominator for the primary analysis.
4. Join permitted outcomes within the declared window by opaque assignment unit
   and revision. Use declared analytics properties for the revision and arm.
   Apply the existing consent and privacy checks at emission, including after
   consent is revoked. Keep raw user identifiers, prompts, and content out of
   event properties.

## Run and conclude

Verify that serving A and pausing both work before enrolling real traffic.
Monitor assignment counts against the planned split and track missing exposure
or outcome data by arm. Pause on unexplained sample-ratio mismatch, unreliable
measurement, or a guardrail breach. Treat a loss of eligibility or consent using
the same rules in both arms and disclose its impact on the analysis.

A pause stops enrollment and immediately serves A to previously assigned units.
Preserve assignment and pause timestamps according to the host's retention
policy. Use a new revision for material changes or a restart after a breach.
Experiments must preserve authorization, approval flows, and other product
safety rules in both arms.

Evaluate the primary metric at the registered end point, with effect size and
uncertainty. If early efficacy stopping is required, register a sequential
analysis plan before enrollment. Report the assignment counts, guardrails, and
any missing data alongside the result. Keep A as the default unless the
registered decision criteria are met and the owner approves rollout.

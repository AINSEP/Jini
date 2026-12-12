# Bug batch B

## Action needed

- Custom browser transports should send the invocation ID in both the JSON response and the `x-frontend-invocation-id` header. Forward that header through proxies and permit it in any applicable CORS policy. The built-in browser bridge sends it. Older clients with valid JSON still work. Without a recognizable session and invocation, the daemon cannot safely reject a pending call.
- Custom sinks with exhaustive switches over `AiTraceEvent` need a `run_activity` case. Custom dashboards can use the existing `tool_errors` count or the SQLite reader's new `outcome_label` for completed runs. The outcome enum is unchanged.
- Allow the SQLite writer to create a table and trigger when it opens an existing v1 trace database. Read-only consumers can continue to read old files. Historical runs are not rewritten.

## 1. Frontend responses

A refused or malformed response rejects its matching pending invocation immediately. Session, origin, mismatched identifier and parsing errors retain a specific diagnosis. A refusal span links the request and tool call. A timeout with a trusted incident receipt keeps that receipt through the route boundary. No client-provided error ID can suppress reporting.

The defect reproduced at the daemon HTTP boundary and in the browser bridge's missing correlation header. No separate failure in the agentic capability definitions was identified. A response that never reaches the daemon can still time out.

## 2. Interrupted runs

Process exit now completes the lifecycle even when inherited pipes delay close. A failed process without a parsed explanation reports the exit code or signal and keeps its redacted stderr tail in operator diagnostics. On restart, the daemon reports abandoned runs and closes their traces from the committed stream. Saved chat cards filter startup chatter and raw event frames. A reference is shown when the reporter returns one.

A missing end timestamp on ordinary close or a normally rehydrated run **did not reproduce**. The missing close notification, restart incident and trace completion paths did reproduce.

## 3. Audit and trace data

The committed stream and trace include approval policy, card or exchange identifiers when available, tool call, decision, actor and time. Attachment acceptance records a count without filenames or content. The first turn supplies missing run model and input fields using the already capture-filtered turn data. Existing run values take precedence.

## 4. Tool history and counts

Count each execution attempt once. A delegated wrapper paired with a bridge execution links both IDs in a separate activity record. The inner call owns the result. A refusal before the bridge counts on its own. Replayed results do not add attempts. A fresh retry counts separately, even when it succeeds. The run-wide error count includes recovered attempts. Individual chat groups still distinguish recovered retries from unresolved failures.

A completed run with failed attempts now says “Finished with N tool errors.” Chat history uses the registered title when present and expands encoded structured JSON. Missing SQLite storage of `tool_errors` **did not reproduce**. A regression test pins the existing column and outcome. The double counting and plain success presentation did reproduce.

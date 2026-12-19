# Signal

The optional Signal connector uses a linked signal-cli REST account in normal
or native mode. The host supplies a JSON credential with `baseUrl`,
`number` (phone or account UUID), and optional `bearerToken`.

Use one host-owned `createSignalConnector` instance per authorized connection
for polling. Its in-memory inbox keeps messages until the host acknowledges
their cursor. A disposable stdio child cannot hold that inbox across calls.
Alternatively, use a dedicated, host-owned MCP process per connection for
inspection and polling. Pairing, filtering by paired peer, and routing messages
are decisions of the host.

For scoped MCP calls, resolve credentials via the lifecycle credential port and
pass them as `JINI_SIGNAL_CREDENTIAL`. Issue the tool-scoped grant only after
host authorization. To send, require host confirmation for the exact receiver
and message before adding `JINI_SIGNAL_APPROVED_TOOL=channel_deliver` to the
single-use grant. Leave this variable unset in a long-running polling process.
The tool never accepts credentials or approval markers in arguments.

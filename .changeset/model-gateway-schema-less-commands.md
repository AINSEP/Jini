---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/mcp": minor
---

Schema-less registrations are now zero-argument commands on model gateways. In 0.7.9,
schema-less tools accepted any arguments. Model gateways now use `EMPTY_COMMAND_INPUT_SCHEMA`
(`additionalProperties: false`) for registrations without an `inputSchema` and reject any supplied
field with `invalid_command_arguments`. To accept arguments, declare an `inputSchema` and provide
an authored `inputExample` when arguments include IDs, URLs, money, or contact information.

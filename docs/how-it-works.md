# How trello-mcp Works

`trello-mcp` is an adapter between an MCP client and Trello's REST API. The MCP
client chooses a tool and supplies structured inputs; the server validates that
call, performs the corresponding Trello request, parses the response with the
tool's configured schema, and returns JSON to the client.

![Diagram showing an MCP client sending a typed tool call to trello-mcp over stdio or Streamable HTTP. Stdio supports either protocol era. Legacy HTTP clients use sessions and modern HTTP requests are stateless. trello-mcp validates tool inputs and outputs, keeps Trello credentials at the REST API boundary, and returns JSON text with structured content while Trello remains the source of truth.](assets/how-it-works/request-flow.svg)

The server does not maintain a second copy of boards, cards, or activity. Trello
remains the source of truth for persistent data and access control.

> **The MCP client is part of the trust boundary.** Tool inputs and results can
> contain private Trello data, and any client-side approval dialog belongs to
> that client. Review its privacy, retention, and approval behavior even when
> `trello-mcp` runs locally.

## Request lifecycle

A usable tool call depends on two setup stages, followed by six stages for each
invocation:

1. **Load runtime configuration at startup.** Zod validates the required
   `TRELLO_API_KEY` and `TRELLO_TOKEN`, transport choice, port, logging level,
   attachment root, and rate-limit and retry settings. Before either transport
   starts, the server resolves the enabled and disabled tool names against its
   built-in catalog. Invalid entries stop startup. A valid selection can be empty.
2. **Establish an MCP connection.** Before invoking a tool, the client connects
   over `stdio` or Streamable HTTP and requests the tool catalog. Legacy HTTP
   clients initialize a session; modern HTTP clients can discover and call tools
   without one. Only selected definitions are registered. Calling an excluded
   or unknown name returns the top-level JSON-RPC error `-32602` (`Tool not
   found`) before a handler runs.
3. **Validate tool input.** Each registered tool has a Zod input schema. Empty
   IDs, missing required values, unsupported enums, malformed URLs, and invalid
   field-specific combinations fail before a Trello request is sent. A
   non-empty ID can still be unknown to Trello and fail at the API boundary.
4. **Build one Trello operation.** The handler delegates network access to the
   shared `TrelloClient`. That client is the only project component that calls
   Trello with `fetch`; it adds the configured API key and token at this
   boundary.
5. **Apply rate control.** A token bucket controls request pacing. If Trello
   returns HTTP `429`, the client retries with exponential backoff, bounded
   jitter, a maximum wait, and a configured total attempt count.
6. **Parse and validate the response.** Successful JSON from Trello is parsed
   with the configured response schema. Each public tool also advertises an
   output schema and validates the exact JSON-compatible handler value against
   it before sending the result. Dynamic board fields and mutation
   acknowledgements use deliberate schemas for their supported shapes.
7. **Return an MCP result.** Successful calls preserve formatted JSON text and
   include matching `structuredContent`. Modern clients receive arrays and
   primitive values directly. Legacy clients receive one object-compatible
   `{ "result": value }` projection for non-object schema roots, including
   every `board_field_get` value even when the value is itself an object. The
   text keeps its original JSON shape. Invalid output is returned as a fixed safe error with
   `isError: true` and no structured content. Known validation,
   authentication, permission, not-found, rate-limit, and Trello API failures
   also report `isError: true`.
8. **Record safe diagnostics.** Each invocation receives a request ID and tool
   logger with duration and error-type metadata. Tool failures use a fixed log
   message and retain only safe status and resource-type details. Logger
   redaction also removes credentials, authorization headers, URLs, paths,
   query strings, and common key/token fields from structured logs.

There is no cross-tool transaction. If a workflow needs several mutations, each
successful call is already persisted in Trello before the next call begins.
Clients should use the discover, inspect, propose, approve, and verify sequence
described in [Trello Workflows](workflows.md).

## Who owns what

### MCP client

Receives your request, chooses a tool, supplies its typed arguments, owns any
approval prompt, and decides how results are presented to you or a model.

### trello-mcp

Validates configuration and tool inputs, applies local pacing and bounded 429
retries, calls Trello, parses the response, and returns a JSON-serializable MCP
result with safely redacted diagnostics.

### Trello

Owns Workspaces, boards, lists, cards, activity, persistent state, and access
control. The configured member and token determine which reads and writes
succeed.

## Choose the process boundary

| Shape | Process and network boundary | Best fit |
| --- | --- | --- |
| Local `stdio` | The MCP client launches a child process. No HTTP listener opens. | One local desktop or command-line client. |
| Direct Node.js — Streamable HTTP | A persistent process listens on the configured port. A firewall, container publisher, or reverse proxy controls reachability. | A service deployment whose network boundary you manage explicitly. |
| Docker Compose — Streamable HTTP | The container accepts connections on internal port `3000`; Docker publishes it on host loopback by default. | Local or operator-managed deployments shared by HTTP-capable clients. |

All three apply the same tool-selection settings. The server's environment
determines the catalog that clients can discover and call.

## Transport boundaries

### stdio

With `TRANSPORT=stdio`, the MCP client launches `trello-mcp` as a local child
process and communicates through standard input and output. The server opens no
HTTP listener. Structured logs go to standard error so they do not corrupt the
MCP protocol stream.

The child process receives Trello credentials from the environment configured
by the MCP client. Its lifetime normally follows the client connection. This is
the smallest boundary for one client on one machine, but the client process and
its configuration are part of the secret-handling boundary.

### Direct Streamable HTTP

With `TRANSPORT=http`, the Node process serves both legacy sessionful and modern
stateless Streamable HTTP at `/mcp` on `HOST:PORT`, defaulting to
`127.0.0.1:3000`. A non-loopback bind
requires `MCP_AUTH_TOKEN` by default. Before session handling, every method
checks any supplied browser origin against loopback and `MCP_ALLOWED_ORIGINS`.
It also checks `Host` against loopback, the concrete bind hostname, and
`MCP_ALLOWED_HOSTS` before reading a request body. Native clients can omit
`Origin`.

The SDK routes 2025-era clients through the sessionful transport. Modern
2026-07-28 requests use the SDK's stateless handler and do not need an
initialization session. Both paths use the same process-wide `TrelloClient` and
rate limiter. Modern `tools/list` advertises private cache scope with a
zero-second TTL. Legacy discovery has no cache hint, so clients should request
the catalog again when needed. A reverse proxy
that rewrites `Host` must configure the exact upstream hostname in
`MCP_ALLOWED_HOSTS`; forwarded host headers are ignored. A wildcard bind does
not allow every hostname: add the DNS name or LAN address clients use to
`MCP_ALLOWED_HOSTS` for direct network access.

`/mcp` is the only MCP route. Requests to any other non-health path return
`404` instead of reaching the MCP transport.

`/healthz` reports that the HTTP process is running. `/readyz` reports whether
it is accepting work and returns the selected transport. These health endpoints
are handled before optional MCP bearer authentication and expose only their
small status payloads.

### Docker Compose

The published-image and local-build Compose files run the HTTP transport inside
a container with `HOST=0.0.0.0` for forwarding, so they require
`MCP_AUTH_TOKEN` by default. Their host port defaults to `127.0.0.1:3000`, so the published port
is loopback-only unless `TRELLO_MCP_HOST_BIND_IP` is deliberately changed.
Compose passes the required credentials and supported runtime settings into the
container; local file uploads additionally require an upload directory to be
mounted and `TRELLO_ATTACHMENT_UPLOAD_ROOT` to point to its absolute container
path.

Changing the Compose bind address makes the service reachable more broadly. For
remote access, place `/mcp` behind HTTPS and an appropriate reverse-proxy,
network, or identity boundary. TLS protects the shared bearer token in transit.

See [Set up your MCP client](client-setup.md) for client-specific configurations and
the README's [environment reference](../README.md#environment) for all runtime
settings.

## HTTP sessions

Legacy 2025-era HTTP clients use sessionful Streamable HTTP:

1. An MCP `initialize` request without a session ID creates a new transport and
   assigns a random MCP session ID.
2. The server stores that transport and MCP server instance in an in-memory map.
3. Subsequent requests must send the returned `Mcp-Session-Id` header.
4. An unknown session ID returns `404`; a non-initialize request without one
   returns `400`.
5. Closing the transport removes the session. Restarting the process clears all
   sessions, so clients must initialize again.

The map belongs to one server process. A multi-replica deployment therefore
needs routing that keeps a session on the process that created it, or another
design that preserves that process-local state. `trello-mcp` does not provide a
shared session store.

Each legacy session has its own MCP server and transport instance. Every
session uses the tool selection fixed at process startup and shares the
process's `TrelloClient`. Modern requests create SDK-managed per-request server
instances and use that same shared client. All requests pass through one local
pacing and 429-retry implementation.

Cancellation stops a request waiting for rate-limit capacity or retry backoff
and aborts downstream fetches when possible. A cancelled write may already have
reached Trello; there is no rollback. Inspect the target in Trello before
retrying an interrupted mutation.

## Authentication boundaries

The two kinds of credentials protect different connections:

| Credential | Required | Boundary | What it does |
| --- | --- | --- | --- |
| `TRELLO_API_KEY` | Yes | `trello-mcp` -> Trello | Identifies the Trello Power-Up/application for outbound REST requests. |
| `TRELLO_TOKEN` | Yes | `trello-mcp` -> Trello | Authorizes outbound requests as the Trello member who granted the token. Trello uses that member's visibility and permissions. |
| `MCP_AUTH_TOKEN` | Non-loopback HTTP by default | MCP client -> HTTP `/mcp` | Requires `Authorization: Bearer <token>` on HTTP MCP requests when set. It is not sent to Trello and has no effect on `stdio`. |

For `stdio`, the client commonly forwards the two Trello values into its child
process environment. For HTTP, the long-running server owns the Trello values;
remote clients should receive only the MCP URL and, when enabled, the separate
HTTP bearer value.

`MCP_AUTH_TOKEN` is one shared-secret check. It does not create per-user
identities, limit individual tools, or reduce the permissions of the configured
Trello token. Every accepted client call uses the same server-side Trello
credentials. Use `auth_whoami` and `auth_token_info` to inspect that identity,
token expiry, and token permissions without making a write.

Follow [Trello API key](trello-api-key.md) for credential creation and rotation.

## Validation and error handling

Validation happens on both sides of each tool handler:

- Configuration schemas reject missing credentials, unsupported transports,
  invalid ports, non-positive rate settings, and non-absolute upload roots at
  startup.
- Tool schemas describe and validate the structured inputs advertised to MCP
  clients. Some tools add relationship checks, such as requiring the value that
  corresponds to a selected custom-field type.
- Trello response schemas validate resource shapes before handlers return data.
  A few upstream decoders accept dynamic values or mutation acknowledgements,
  then each tool's output schema checks the exact public shape before the MCP
  result is sent. `board_field_get` allows defined scalar, null, preference and
  label-name forms while preserving safe projected fields.

The server translates expected failures into stable categories. Authentication
errors recommend checking the configured credentials; permission and not-found
errors distinguish resources that the token cannot access; persistent `429`
responses become a rate-limit error. Network failures, non-JSON responses, and
non-success Trello responses do not become successful tool results. The
configured output schema validates final handler data, including responses
whose upstream endpoint has a dynamic shape.

Validation protects the protocol boundary, but it cannot decide whether a
valid mutation matches the user's intent. A syntactically correct card ID and
title can still target the wrong board. That is why workflows resolve names to
current IDs and show the proposed target before writing.

## Rate limiting and retries

Each `TrelloClient` owns one token bucket, configured by default with a capacity
of 100 and a 10-second refill interval. A request that finds the bucket empty
waits for the calculated refill time. This is local request pacing, not a strict
distributed quota or a guarantee that every concurrent workload stays below
Trello's server-side limits.

Trello `429` responses receive a separate retry policy. Defaults are three total
attempts, a 100 ms exponential-backoff base, and a 2,000 ms cap for each wait;
bounded jitter reduces synchronized retries. These values can be changed with
the `TRELLO_RATE_LIMIT_*` and `TRELLO_RETRY_*` environment settings.

Only HTTP `429` responses use this retry loop. The server does not automatically
repeat every network, authentication, permission, validation, `5xx`, or write
failure. After the configured attempts are exhausted, the client receives an
error and should wait or narrow the workflow rather than assuming the mutation
succeeded.

## Results, logging, and safety boundaries

- Every successful tool result is checked against its advertised output schema
  and includes both its formatted JSON text and structured content. The MCP
  client is responsible for presenting or interpreting that result for the
  user. Protocol-era compatibility can wrap non-object structured values for
  legacy clients while keeping the text in its original shape.
- Trello data is not cached as a local board mirror. Read again when current
  state matters, especially after a write or when other members and automations
  may be active.
- The server performs a mutation as soon as it receives a valid write tool call.
  It has no universal preview, approval dialog, `confirm` property, transaction,
  or rollback layer. Any client-side permission prompt is a feature of that
  client, not a server guarantee.
- Archive operations are the recoverable cleanup path for cards and lists.
  Permanent deletion tools exist for cards, labels, checklists, checklist items,
  comments, and attachments and should be invoked only for an explicit target
  and explicit user intent.
- Local attachment uploads are disabled unless an absolute
  `TRELLO_ATTACHMENT_UPLOAD_ROOT` is configured. The server resolves the real
  path, rejects directories and paths outside that root, and reads only a file
  already available on the server or inside the container.
- The logger redacts credential-bearing and request-location fields. Do not add
  secrets to prompts, tool inputs, filenames, card text, or other user content
  and assume log redaction will make that safe.
- Trello enforces the configured member's resource visibility and role. The MCP
  bearer token only controls entrance to `/mcp`; it does not grant or constrain
  Trello permissions.

For the implemented surface and intentionally unsupported Trello domains, see
[API Coverage](api-coverage.md). For operational safeguards, see the README's
[Security Notes](../README.md#security-notes).

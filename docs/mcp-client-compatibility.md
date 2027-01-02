# MCP client compatibility

Choose a client that can launch a local process or connect to a Streamable HTTP
server. Use the [client setup guide](client-setup.md) for installation commands,
configuration examples and restart steps.

The server uses the TypeScript MCP SDK v2 and supports both protocol eras:
legacy clients using the 2025-11-25 protocol and modern clients using
2026-07-28. Stdio pins the era for each process connection. HTTP routes legacy
clients through independent sessions and serves modern clients statelessly at
the same `/mcp` endpoint. The SDK version (`2.6.0`) is separate from the MCP
protocol revision negotiated by a client.

<span id="evidence-labels" class="legacy-anchor" aria-hidden="true"></span>
<span id="2026-08-07-validation-environment" class="legacy-anchor" aria-hidden="true"></span>

## Choose a transport

- **Local stdio** works when the client can start Node.js 24 on the machine
  with the built server. Give it the absolute path to `dist/index.js`, set
  `TRANSPORT=stdio` and pass `TRELLO_API_KEY` and `TRELLO_TOKEN` to the child.
  There is no HTTP listener. A GUI app may need the absolute path to Node too.
- **Streamable HTTP** works when the client can reach the server’s `/mcp`
  endpoint. Keep Trello credentials on the server. Both Compose setups require
  `MCP_AUTH_TOKEN` by default. The client must send the matching
  `Authorization: Bearer <token>` header on each protected request. Clients can
  use either supported protocol era over Streamable HTTP. Legacy SSE transport
  is not provided.

Keep local HTTP on loopback. A cloud client cannot reach your computer’s
`127.0.0.1`. For remote access, use HTTPS and restrict access to trusted
clients. Browser clients may also need their exact origin in
`MCP_ALLOWED_ORIGINS`. Read the [security guide](../README.md#security-notes)
before exposing a server. Everyone using one instance acts as the same
configured Trello account.

The advertised output schema is validated before each successful result is
sent. Modern clients receive arrays and primitive values directly. Legacy
clients receive one object-compatible `result` projection for array and
primitive roots and for every `board_field_get` value, including objects. The
formatted JSON text keeps the original shape in both eras. Modern `tools/list`
advertises `cacheScope: private` and `ttlMs: 0`. Legacy discovery has no cache
hint. Do not assume a catalog remains cached across requests.

HTTP checks the `Host` header before reading the MCP body. On a wildcard bind,
add each DNS name or LAN IP clients use to `MCP_ALLOWED_HOSTS`. A reverse proxy
must validate the public `Host` and pass an allowed `Host` upstream. Browser
origins are checked separately against loopback and `MCP_ALLOWED_ORIGINS`.

<span id="current-validation-record" class="legacy-anchor" aria-hidden="true"></span>
<span id="named-client-test-details" class="legacy-anchor" aria-hidden="true"></span>

## Configure your client

### Codex

Choose one [Codex configuration](client-setup.md#codex) in
`~/.codex/config.toml`. For stdio, use `env_vars` to forward the exported
Trello credentials. For protected HTTP, use `bearer_token_env_var`. Start a
new session after edits and inspect the connection with `/mcp`.

### Claude Code

Use the [Claude Code recipe](client-setup.md#claude-code) for `.mcp.json`.
Export the variables referenced by the chosen entry before starting the client.
Set the HTTP transport type explicitly. Review the project trust prompt and
run `claude mcp list` to inspect the connection.

### Claude Desktop

Use the [manual stdio entry](client-setup.md#claude-desktop) and fully quit
and reopen the app after editing it. Protect the user-local JSON file because
it contains plaintext credentials. This project ships no `.mcpb` extension.
The manual entry has no documented custom HTTP bearer-header setting.

### VS Code

The [desktop VS Code recipes](client-setup.md#vs-code) prompt for passwords.
Agent Host does not forward these editor-managed `.vscode/mcp.json` inputs. On
the host running Copilot, put a native `mcpServers` entry in the workspace-root
`.mcp.json` or `~/.copilot/mcp-config.json`. Use `${TRELLO_API_KEY}` and
`${TRELLO_TOKEN}` references in stdio `env`, or `Bearer
${TRELLO_MCP_BEARER_TOKEN}` in an HTTP `Authorization` header. Agent Host
entries do not support interactive inputs or `envFile`. Claude Code also uses
environment references in its own `.mcp.json`, with separate configuration
fields. Use **MCP: List Servers** in desktop VS Code to restart the server or
inspect its output.

### OpenCode

Put the [OpenCode entry](client-setup.md#opencode) under `mcp.servers` and
relaunch after changes. In Code Mode, look under the server name for grouped
tools. Set `codemode: false` only if you want individual tools exposed.

### MCP Inspector

Use the [Inspector commands](client-setup.md#mcp-inspector-and-manual-clients)
to check either transport. Keep configuration in the ignored local file and
put `--cli` first. With stdio, placeholder Trello credentials are enough for
initialization and `tools/list`. Protected HTTP still requires the server’s
bearer token.

<span id="2026-08-2930-docker-toolkit-validation-environment" class="legacy-anchor" aria-hidden="true"></span>

### Docker MCP Toolkit/Gateway

For a Gateway-managed stdio process, check the selected
[Docker profile](https://docs.docker.com/ai/mcp-catalog-and-toolkit/profiles/),
image version, secret mappings and tool allowlist. Gateway may expose its own
helpers or restrict individual Trello tools. Compare tool names with the
[tool catalog](../README.md#tool-catalog). Use MCP discovery to check stdio.
The `/healthz` and `/readyz` endpoints apply only to HTTP.

<span id="live-trello-workflow-status" class="legacy-anchor" aria-hidden="true"></span>
<span id="documentation-and-visual-review" class="legacy-anchor" aria-hidden="true"></span>

## Check the connection safely

1. Connect and request `tools/list`. Discovery makes no Trello API call.
   An empty list can be intentional if the server filters out every tool.
2. To confirm the account with real credentials, review and approve the
   read-only `auth_whoami` call if enabled. The result includes account data
   visible to the client. You can check access without creating or editing a card.
3. If a connection fails, compare the transport, environment and endpoint with
   the [troubleshooting guide](troubleshooting.md). Remove secrets and private
   Trello data from any logs you share.

# trello-mcp

A self-hostable [Model Context Protocol](https://modelcontextprotocol.io/) server that lets MCP-compatible clients work with [Trello](https://trello.com/) cards, lists, labels, attachments, checklists, members, and card activity.

The project is intentionally self-hostable and reusable. Contributions, adaptations, and focused issue reports are welcome.

The roadmap is, of course, tracked on Trello, and `trello-mcp` helps keep it up to date: [trello-mcp roadmap](https://trello.com/b/GnKmvuHz/trello-mcp-enthouan-trello-mcp).

## Disclaimer

trello-mcp is an independent, community-maintained project. It is not an official Trello or Atlassian product, service, or MCP implementation, and it is not affiliated with, endorsed by, or sponsored by Trello or Atlassian.

This project exists to make it easier for MCP-compatible LLM clients to interface with Trello through Trello's [public API](https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/) and user-provided API credentials.

Looking for Trello's official hosted MCP server? Visit [Trello MCP](https://trello.com/mcp) and use the endpoint documented by Trello: `https://mcp.trello.com/v1`.

## Documentation

The complete project documentation is available at [trello-mcp.com](https://trello-mcp.com/):

- [Get started](https://trello-mcp.com/getting-started/)
- [Create a Trello API key and token](https://trello-mcp.com/getting-started/trello-api-key/)
- [Set up your MCP client](https://trello-mcp.com/getting-started/clients/)
- [Browse the tool catalog](https://trello-mcp.com/reference/tools/)
- [Review API coverage and non-goals](https://trello-mcp.com/reference/api-coverage/)
- [Understand Security & Data](https://trello-mcp.com/guides/security/)
- [Operate a running deployment](https://trello-mcp.com/guides/operations/)
- [Troubleshoot an installation](https://trello-mcp.com/guides/troubleshooting/)
- [Official MCP Registry installation, releases, and recovery](docs/mcp-registry.md)
- [Docker Hub publishing, setup, and recovery](docs/dockerhub.md)
- [Glama listing](https://glama.ai/mcp/servers/enthouan/trello-mcp) ([validation status](docs/glama-readiness.md#acceptance-checklist))

## Features

### Board Discovery

- List boards visible to the authenticated Trello member.
- Read basic board metadata.
- List open, closed, or all lists on a board.
- List open, closed, visible, or all cards on a board.
- List board labels, members, and memberships.
- Create, inspect, update, and delete board labels.
- Create, inspect, rename, archive, unarchive, and move lists between boards.

### Card Workflows

- Read cards by id, short id, or Trello card URL.
- Create cards with title, description, due date, position, members, and labels.
- Update card metadata including title, description, due date, due completion, and archived state.
- Move cards between lists or boards.
- Apply and remove existing labels on cards.
- Permanently delete cards only when explicitly requested.

### Card Context

- List cards in a Trello list.
- List card attachments, inspect individual attachments, add public URL attachments, and upload server-local files from an explicitly configured directory.
- List, create, rename, and delete card checklists, and manage checklist items.
- List card members and add or remove members.
- Read card actions and activity history.
- Add, edit, and delete Trello card comments.

### Search Workflows

- Search Trello cards, boards, members, and workspaces using Trello search text and operators.
- Scope search results to specific boards, cards, or workspaces.
- Look up Trello members by name or username before assignment.
- Read member profiles, assigned cards, boards, and workspaces.

### Workspace Discovery

- List Trello workspaces visible to the authenticated member.
- Read workspace metadata, boards, and members.

### Self-Hosted Runtime

- Run with Docker Compose using the published GHCR image.
- Build locally with a separate Compose file.
- Use Streamable HTTP for container deployments.
- Use stdio for local MCP clients that launch the server as a child process.
- Choose which built-in tools clients can discover and call on each server.
- Keep stdio logs on stderr so local MCP clients receive protocol-only stdout.
- Expose HTTP health and readiness endpoints.
- Bind direct HTTP to loopback by default and check browser origins on every MCP request.
- Validate config, tool input, and Trello API responses with Zod.
- Redact Trello credentials from logs.
- Run typecheck, lint, build, tests, and coverage in GitHub Actions.

## Quick Start

### 1. Get Trello API Credentials

Trello API keys are created from an app in Trello's App Admin Portal. Each person running this server should use their own Trello account and token. Follow the dedicated [Trello API credentials guide](docs/trello-api-key.md) for the current, security-focused walkthrough.

In short: create or select an app at [trello.com/apps/admin](https://trello.com/apps/admin), generate a key from its **API Key** tab, then use the nearby **Token** link to review and authorize access for the intended Trello member.

You will use those values as:

```bash
TRELLO_API_KEY=your-api-key
TRELLO_TOKEN=your-token
```

### 2. Choose an Install Path

#### Option A: Run the Published Docker Image

Use this path if you just want to run the server. It pulls the prebuilt image from GHCR and does not build anything locally.

```bash
git clone https://github.com/enthouan/trello-mcp.git
cd trello-mcp
cp .env.example .env
```

Edit `.env` and set the Trello credentials and a separate random `MCP_AUTH_TOKEN` (generate one with `openssl rand -hex 32`). Configure the same bearer token in your HTTP client.

```bash
TRELLO_API_KEY=your-api-key
TRELLO_TOKEN=your-token
TRANSPORT=http
LOG_LEVEL=info
TRELLO_RATE_LIMIT_CAPACITY=100
TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS=10000
TRELLO_RETRY_MAX_ATTEMPTS=3
TRELLO_RETRY_BASE_DELAY_MS=100
TRELLO_RETRY_MAX_DELAY_MS=2000
MCP_AUTH_TOKEN=your-generated-secret
TRELLO_MCP_HOST_BIND_IP=127.0.0.1
TRELLO_MCP_HOST_PORT=3000
TRELLO_MCP_IMAGE_TAG=latest
TRELLO_MCP_NETWORK=trello-mcp_network
```

Start the published image:

```bash
docker compose up -d --wait --wait-timeout 120
```

The default `docker-compose.yml` uses:

```text
ghcr.io/enthouan/trello-mcp:latest
```

Docker Compose values such as image tag, host bind IP, host port, and network name can be overridden with environment variables or the `.env` file. The compose files document their defaults at the top; for example, `TRELLO_MCP_IMAGE_TAG` defaults to the `latest` tag in `docker-compose.yml` (`latest` follows the `main` branch, and release tags such as `X.Y` and `X.Y.Z` are available for versioned deployments), `TRELLO_MCP_HOST_BIND_IP` defaults to `127.0.0.1` for local-only access, `TRELLO_MCP_HOST_PORT` defaults to `3000` and maps that host port to the container's fixed internal `3000` listener, while `TRELLO_MCP_NETWORK` defaults to `trello-mcp_network`. Set `TRELLO_MCP_HOST_BIND_IP=0.0.0.0` only when you intentionally want Docker to publish the service on all host interfaces, such as for LAN access.

**Upgrading a tokenless Compose HTTP installation?** Before upgrading, set `MCP_AUTH_TOKEN` on the server and configure every HTTP client to send `Authorization: Bearer <token>` with that same secret. Use the updated Compose file, or add `HOST=0.0.0.0` to your custom service environment so Docker can forward the port. The server requires a token for that bind even when Docker publishes only to host loopback. For an intentionally tokenless deployment protected by another layer, see the [configuration reference](docs/configuration.md#http-authentication-and-exposure).

Container health follows `TRANSPORT`: HTTP checks `/healthz` on the configured bind address and `PORT` (default `3000`), while stdio uses process liveness and lets the attached MCP client check
protocol responsiveness. Compose inherits this image health check.

Keep the Trello rate-limit and retry values at their defaults unless logs show `trello rate limit wait` or `trello request rate limited; retrying` during large workflows. Lower the capacity for shared tokens or constrained deployments; raise it carefully only after narrowing the workflow's board, card, field, and pagination scope.

For repeatable deployments, select a release and pin its verified index digest.
See [image trust and read-only verification](docs/mcp-registry.md#image-trust-and-verification)
for SBOM/provenance inspection and the GHCR signing policy. Metadata integrity
checks do not authenticate a publisher. The table lists GHCR tags.
| Tag | Use case |
| --- | --- |
| `latest` | Follows the current `main` branch build. Use it when you intentionally want the newest main-branch image. |
| `X.Y` | Follows the newest patch release in a minor line, moving to the image built from the latest matching `vX.Y.Z` tag. |
| `X.Y.Z` | Identifies an exact release, preserved by project policy. Pin its verified digest for immutable bytes. |
| `sha-<commit>` | Identifies a commit build; a stable release can repair this alias to its verified release digest. |

Docker Hub and GHCR both publish `latest` from `main`. After publication,
`docker.io/enthouan/trello-mcp:latest` and `ghcr.io/enthouan/trello-mcp:latest`
resolve to the same multi-platform image digest. Pin an exact `X.Y.Z` tag on
either registry to stay on a stable release. [Docker Hub tags](https://hub.docker.com/r/enthouan/trello-mcp/tags)

You can also run the published image directly with the same private `.env` file. Set the container bind explicitly for port forwarding.

```bash
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env -e HOST=0.0.0.0 \
  ghcr.io/enthouan/trello-mcp:latest
```

#### Option B: Build Locally from Source

Use this path if you want to develop the project, test local changes, or build the Docker image yourself.

Local development uses Node.js 24.x and the pinned `pnpm@10.34.1` package manager through Corepack.

```bash
git clone https://github.com/enthouan/trello-mcp.git
cd trello-mcp
cp .env.example .env
```

Set the Trello credentials and `MCP_AUTH_TOKEN` in `.env` as in Option A, then build and run locally:

```bash
docker compose -f docker-compose.local.yml up --build -d --wait --wait-timeout 120
```

This uses `docker-compose.local.yml`, which builds from the local `Dockerfile` and tags the image as `trello-mcp:local`.

For a non-Docker local build:

```bash
corepack enable
corepack prepare pnpm@10.34.1 --activate
corepack pnpm install --frozen-lockfile
corepack pnpm build:clean
```

Then run the compiled server directly:

```bash
TRELLO_API_KEY=your-api-key TRELLO_TOKEN=your-token TRANSPORT=stdio node dist/index.js
```

Treat the token like a password. Do not commit it, paste it in logs, or share it in PRs.

### 3. Connect Your MCP Client

Choose the transport by where the server runs:

| Your setup | Choose | Client receives |
| --- | --- | --- |
| A built clone and the MCP client are on the same machine | `stdio` | A local command plus Trello credentials in the child-process environment |
| The server runs in Docker, behind a reverse proxy, or on another host | Streamable HTTP | An `/mcp` URL and the matching bearer token for a protected server |

The [Set up your MCP client guide](docs/client-setup.md) has current, sanitized
examples for Claude Desktop, Claude Code, Codex CLI, VS Code, OpenCode, MCP
Inspector, and other manual clients. It also covers restart
requirements, HTTP bearer support and secret handling.

### 4. Verify

If you chose Streamable HTTP, check the server:

```bash
curl http://127.0.0.1:3000/healthz
curl http://127.0.0.1:3000/readyz
```

If you changed `TRELLO_MCP_HOST_PORT`, replace `3000` with that host port. If you changed `TRELLO_MCP_HOST_BIND_IP` from `127.0.0.1`, use a hostname or IP address that can reach the bound host interface.

Confirm that the MCP client discovers the expected tools. By default it sees
the full [tool catalog](#tool-catalog). To expose only three board-reading tools,
set `TRELLO_ENABLED_TOOLS=board_lists,list_cards,card_get` in the stdio child's
environment or the HTTP server's environment (including the Compose `.env`).
Restart the process or recreate the container, then reconnect the client.
The client guide includes a [read-only check for this selection](docs/client-setup.md#verify-a-selected-catalog).

## Trello Credentials

This server currently uses Trello API key + token authentication. Follow the dedicated [Trello API credentials guide](docs/trello-api-key.md) for a security-focused walkthrough, with links to Trello's official App Admin Portal, authorization, and revocation documentation.

Use the read-only `auth_whoami` and `auth_token_info` tools to verify which Trello member the configured credentials authenticate as and to inspect the configured token's owner, expiration, and permissions. These tools are diagnostics only; this server does not implement OAuth redirects, token creation, token refresh, token revocation, or other token lifecycle management.

## Set up your MCP client

Use the canonical [Set up your MCP client guide](docs/client-setup.md) for transport
selection and client-specific configuration. Keep Trello credentials in the
`stdio` child environment or on the HTTP server; an HTTP client needs only the
`/mcp` endpoint and, when `MCP_AUTH_TOKEN` is enabled, a supported bearer-header
configuration.

The server uses TypeScript MCP SDK v2, which is separate from the date-based
protocol revision negotiated by each client. Legacy clients use protocol
`2025-11-25` and sessionful HTTP. Modern clients use `2026-07-28` and stateless
HTTP. Both work over stdio. Successful tool calls include JSON text and
validated structured content. Legacy clients receive an object-compatible
projection for array and primitive results, including every `board_field_get`
value.

Check [MCP client compatibility](docs/mcp-client-compatibility.md) for launch
requirements, client-specific limitations and safe discovery with `tools/list`.

## Verify a local package or image

After installing a locally packed artifact in an isolated directory, exercise
the compiled server over explicit legacy and modern stdio and Streamable HTTP
with synthetic credentials and intercepted Trello responses:

```bash
corepack pnpm compat:artifact --package-dir /path/to/installed-package
```

For a local production image built as `trello-mcp`, mount only the harness and
its dependencies read-only. The container has no network except its own
loopback, and the probe still runs with the image's Node process:

```bash
docker run --rm --pull=never --network=none --read-only --no-healthcheck \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --tmpfs /tmp:size=64m,nosuid,nodev,noexec \
  --mount type=bind,source="$PWD/node_modules",target=/harness/node_modules,readonly \
  --mount type=bind,source="$PWD/package.json",target=/harness/package.json,readonly \
  --mount type=bind,source="$PWD/tsconfig.json",target=/harness/tsconfig.json,readonly \
  --mount type=bind,source="$PWD/scripts",target=/harness/scripts,readonly \
  --mount type=bind,source="$PWD/src",target=/harness/src,readonly \
  --mount type=bind,source="$PWD/tests/fixtures",target=/harness/tests/fixtures,readonly \
  --workdir=/harness --entrypoint=node trello-mcp \
  /harness/node_modules/tsx/dist/cli.mjs \
  /harness/scripts/artifact-compatibility.ts --package-dir /app
```

The harness requires exactly four intercepted reads total, one for each
protocol and transport combination, before it reports success. It does not
publish an image or contact Trello.

## Environment

See the [configuration reference](docs/configuration.md) for deployment-specific
applicability, secret handling, rate-limit tuning, Compose controls, and local
attachment-upload requirements.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TRELLO_API_KEY` | yes | | Trello API key. |
| `TRELLO_TOKEN` | yes | | Trello token for token auth. |
| `HOST` | no | `127.0.0.1` | Direct HTTP listener address. Both Compose files set `0.0.0.0` inside the container. |
| `MCP_AUTH_TOKEN` | for non-loopback HTTP binds by default | | A separate secret for clients. When set, every request to `/mcp` requires `Authorization: Bearer <token>`. |
| `MCP_ALLOWED_ORIGINS` | no | | Comma-separated exact browser origins allowed at `/mcp`, in addition to loopback origins. Native clients can omit `Origin`. |
| `MCP_ALLOWED_HOSTS` | no | | Comma-separated exact HTTP `Host` names for direct DNS/LAN clients or trusted reverse proxies that rewrite `Host`. Use hostnames or IP addresses without schemes, ports, paths, or wildcards. Forwarded host headers are ignored. |
| `ALLOW_UNAUTHENTICATED_EXPOSURE` | no | `false` | Set `true` to permit a non-loopback HTTP listener without a token when another layer controls access. A configured token is always enforced. |
| `TRELLO_ATTACHMENT_UPLOAD_ROOT` | no | | Absolute server-side directory that enables local file attachment uploads. Leave unset to disable local uploads. |
| `TRELLO_ENABLED_TOOLS` | no | All built-in tools | Restrict this instance to the exact, case-sensitive tool names in a comma-separated list. |
| `TRELLO_DISABLED_TOOLS` | no | None | Remove these exact names, including any also present in the enabled list. |
| `TRELLO_RATE_LIMIT_CAPACITY` | no | `100` | Token-bucket capacity for Trello requests before the client waits for a refill. Must be a positive integer. |
| `TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS` | no | `10000` | Token-bucket refill interval in milliseconds. Must be a positive integer. |
| `TRELLO_RETRY_MAX_ATTEMPTS` | no | `3` | Total attempts for a Trello request when Trello returns HTTP `429`. Must be a positive integer. |
| `TRELLO_RETRY_BASE_DELAY_MS` | no | `100` | Exponential backoff base delay in milliseconds for HTTP `429` retries, with bounded jitter. Must be a positive integer. |
| `TRELLO_RETRY_MAX_DELAY_MS` | no | `2000` | Maximum delay in milliseconds for any HTTP `429` retry wait. Must be a positive integer. |
| `TRANSPORT` | no | `http` | `http` or `stdio`. |
| `PORT` | no | `3000` | HTTP listen port for the Node process. Docker Compose keeps the container listener on `3000` and uses `TRELLO_MCP_HOST_PORT` for the published host port. |
| `LOG_LEVEL` | no | `info` | Pino log level. |
| `TRELLO_MCP_HOST_BIND_IP` | no | `127.0.0.1` | Docker Compose host interface bind address. Keep `127.0.0.1` for local-only access; set `0.0.0.0` to publish on all host interfaces for intentional network/LAN exposure. |
| `TRELLO_MCP_HOST_PORT` | no | `3000` | Docker Compose host port mapped to the container's fixed internal `3000` listener. |
| `TRELLO_MCP_IMAGE_TAG` | no | `latest` | Published image tag; `latest` follows `main`, `X.Y` follows the newest patch in that minor release line, and `X.Y.Z` pins to an exact release. |
| `TRELLO_MCP_NETWORK` | no | `trello-mcp_network` | Docker Compose bridge network name. |

Leave unused selectors unset. Blank entries and unknown names fail startup.
Disabling every selected tool starts the server with an empty `tools/list`.
Direct calls to excluded or unknown names receive a top-level JSON-RPC error
with code `-32602` and message `Tool not found`. HTTP authentication, Trello
permissions, and the attachment upload root still apply. At the default log
level, each process writes its selected tool names to stderr at startup.
See [Read the startup catalog](docs/operations.md#read-the-startup-catalog).
For failed startup, see
[Read startup configuration errors](docs/operations.md#read-startup-configuration-errors).

## Live Trello Smoke Tests

Normal tests are mocked and offline. `corepack pnpm test`, `corepack pnpm test:coverage`, and the default CI workflow never require Trello credentials and never contact Trello.

The smoke and regression runners launch the compiled server for read-only
protocol probes. Run `corepack pnpm build` before either local live command.

For release validation against real Trello, use the explicit live smoke command:

```bash
TRELLO_LIVE_SMOKE=1 \
TRELLO_LIVE_SMOKE_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm smoke:live
```

You may use `TRELLO_LIVE_SMOKE_BOARD_URL` instead of `TRELLO_LIVE_SMOKE_BOARD_ID`; Trello `trello.com/b/...` board URLs are normalized to their short link, then the harness resolves the canonical board id with `board_get` before creating anything. Non-board URLs are rejected without logging their raw value or query string. `TRELLO_LIVE_SMOKE_RUN_ID` is optional and is included in temporary artifact names when set.

Set `TRELLO_LIVE_REQUIRE_PUBLIC_BOARD=1` when output may be published. The harness then verifies Trello reports the board as public before recording its identity or performing writes. This is optional for local private disposable-board validation.

Safety model:

- The command exits before any Trello request unless `TRELLO_LIVE_SMOKE=1`, Trello credentials, and a smoke board id or URL are all present.
- The configured board should be a disposable board reserved for validation, not an active production board.
- The harness creates uniquely named temporary lists, one card, one label, one checklist, one checklist item, and one comment. It deletes the card and label, archives the temporary lists, and verifies that no open temporary lists, cards, or labels remain.
- Cleanup runs even when an intermediate validation step fails. It also searches for uniquely prefixed lists, cards, and labels that Trello created before a response validation failure could track them. Cleanup failures are reported and cause the command to fail.
- The harness invokes the existing tool handlers with a real `TrelloClient`, so tool input validation, Trello response validation, retry/rate-limit handling, and credential redaction stay on the normal code path.
- After the public-board check and before identity output or writes, it runs genuine read-only MCP probes over stdio and Streamable HTTP with explicit legacy and modern protocol modes. The report records only the transport, mode, negotiated era and version, tool count, and a fixed failure stage.
- The harness does not log API keys, tokens, credential-bearing URLs, raw environment objects, or raw request data.

The smoke flow validates representative v1.0 workflows:

- Auth and discovery: `auth_whoami`, `auth_token_info`, `list_boards`, board reads, lists, cards, labels, members, memberships, and custom-field discovery.
- List and card writes: disposable list creation/rename/archive, card create/read/update/due-date/position/archive/restore/move/delete.
- Checklist and item behavior: checklist creation/rename/deletion plus item create/list/update/check/delete.
- Labels and members: disposable label create/read/update/apply/remove/delete, plus authenticated-member assignment/removal when that member is visible on the smoke board.
- Card activity: comment create/update/list/delete on the disposable card.

## Live Trello Regression Tests

`corepack pnpm smoke:live` is the shallow release smoke check: it proves the most important workflow can authenticate, create disposable artifacts, mutate them, and clean up. `corepack pnpm regression:live` is the broader opt-in release-validation suite. It walks the public MCP tool surface by domain, reports live coverage against the registered tool catalog, and makes skipped or missing live coverage visible.

The regression suite has a separate opt-in gate from smoke tests:

```bash
TRELLO_LIVE_REGRESSION=1 \
TRELLO_LIVE_REGRESSION_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm regression:live
```

Use `TRELLO_LIVE_REGRESSION_BOARD_URL` instead of `TRELLO_LIVE_REGRESSION_BOARD_ID` when a `trello.com/b/...` board URL is more convenient. Non-board URLs are rejected before any Trello request and without logging raw query strings.

Set `TRELLO_LIVE_REQUIRE_PUBLIC_BOARD=1` when output or the JSON report may be published. The harness then verifies Trello reports every configured board as public before recording its identity or performing writes. Local private disposable-board runs can omit this flag and keep their output private.

Set `TRELLO_LIVE_REGRESSION_SECONDARY_BOARD_ID` or `TRELLO_LIVE_REGRESSION_SECONDARY_BOARD_URL` when you want live coverage for cross-board list moves. The secondary board is optional for local runs; when it is absent, `list_move_to_board` is reported as an intentional runtime skip instead of missing coverage. A local focused run that does not include cross-board moves leaves the secondary board unresolved. Full runs and hosted public-board validation check both configured boards before protocol probes, identity output, or writes. When it is present, the suite resolves it with `board_get`, confirms the token can see it through `list_boards`, verifies it is open and different from the primary board, then moves only disposable lists between the two boards.

Targeted runs are useful when debugging a domain or one tool:

```bash
TRELLO_LIVE_REGRESSION=1 \
TRELLO_LIVE_REGRESSION_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm regression:live --domain cards
```

```bash
TRELLO_LIVE_REGRESSION=1 \
TRELLO_LIVE_REGRESSION_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm regression:live --tool card_attachment_upload
```

```bash
TRELLO_LIVE_REGRESSION=1 \
TRELLO_LIVE_REGRESSION_BOARD_ID=your-primary-disposable-board-id-or-short-link \
TRELLO_LIVE_REGRESSION_SECONDARY_BOARD_ID=your-secondary-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm regression:live --tool list_move_to_board
```

You may also use `TRELLO_LIVE_REGRESSION_DOMAINS=cards,attachments` and `TRELLO_LIVE_REGRESSION_TOOLS=card_get,card_update`. Supported domains are `auth`, `boards`, `lists`, `cards`, `labels`, `checklists`, `members`, `workspaces`, `search`, `custom-fields`, `comments-actions`, and `attachments`.

Set `TRELLO_LIVE_REGRESSION_REPORT_JSON=reports/live-regression.json` to emit a machine-readable report in addition to the human-readable terminal report. The report groups tools by domain and shows:

- `covered`: tool handlers successfully exercised against Trello.
- `skipped`: intentional runtime skips, such as no visible workspace, no board custom fields, or upload coverage not configured.
- `unsupported`: non-goal live cases that are intentionally outside regression coverage, such as `board_create`.
- `missing`: selected public tools with no regression coverage classification. Missing coverage fails the command so new public tools do not silently disappear from release validation.
- cleanup status, including attempted/completed cleanup steps and any remaining prefix-matched open artifacts.
- a separate transport-probe matrix for legacy 2025-11-25 and modern 2026-07-28 clients over stdio and Streamable HTTP, including observed era, version, and fixed failure stage. These read-only probes are distinct from the direct-handler coverage above.

The JSON report keeps `coverage` for direct-handler results and marks it with
`coverageMode: "direct-handler"`. `protocolEvidence` holds the separate MCP
transport probes. Board identity and created artifact details are represented
by status fields and counts, so consumers that used the former identity-bearing
fields should switch to those safe fields.

Regression safety model:

- The command exits before any Trello request unless `TRELLO_LIVE_REGRESSION=1`, Trello credentials, and a regression board id or URL are all present.
- The configured board should be a disposable board reserved for validation, not an active production board.
- The optional secondary board should also be disposable. It is only mutated for `list_move_to_board`, and only with lists created by the regression run.
- Temporary artifacts use a unique run id and the `trello-mcp live regression ...` prefix. Set `TRELLO_LIVE_REGRESSION_RUN_ID` when you want a human-readable run marker.
- Cleanup runs after intermediate failures. It removes tracked temporary cards, labels, attachments, member/label assignments, custom-field values, and archives temporary lists. It also searches all configured regression boards for prefix-matched lists, cards, and labels that were created before the response could be tracked.
- The suite invokes registered tool handlers with a real `TrelloClient`; it does not call Trello through a separate ad hoc client.
- The suite does not log API keys, tokens, credential-bearing URLs, raw environment objects, or raw request data.

Local file upload coverage is skipped by default. To include `card_attachment_upload`, both the normal upload root and an explicit regression test file must be configured:

```bash
TRELLO_ATTACHMENT_UPLOAD_ROOT=/absolute/path/to/trello-uploads \
TRELLO_LIVE_REGRESSION_UPLOAD_FILE=sample.txt \
TRELLO_LIVE_REGRESSION=1 \
TRELLO_LIVE_REGRESSION_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm regression:live --domain attachments
```

The upload file path may be relative to `TRELLO_ATTACHMENT_UPLOAD_ROOT` or absolute, but it must resolve inside the upload root.

If the live env vars are absent during local validation, record the live command as skipped. The skipped state is explicit: `corepack pnpm smoke:live` and `corepack pnpm regression:live` fail before contacting Trello and print the missing variable names. Do not add either command to normal CI unless the job is intentionally secret-backed and opt-in.

### GitHub Actions

The repository includes a `Live Trello Smoke` workflow for PR, post-merge `main`, and release validation. It runs on same-repository pull requests, pushes to `main`, and manual dispatch. Fork pull requests are skipped so Trello credentials are not exposed to untrusted PR code.

The workflow runs the offline gates (`pnpm typecheck`, `pnpm lint`, `pnpm build`, and `pnpm test`) before the secret-backed live smoke step.

Before using it, configure a GitHub Environment named `live-smoke` with these secrets:

| Secret | Description |
| --- | --- |
| `TRELLO_LIVE_SMOKE_API_KEY` | Trello API key for a dedicated smoke-test Trello member. |
| `TRELLO_LIVE_SMOKE_TOKEN` | Trello token for that same member, with write access to the disposable smoke board. |

Use environment required reviewers if the repository has more than one maintainer or if the token can access anything beyond the smoke board. The workflow maps those secrets to `TRELLO_API_KEY` and `TRELLO_TOKEN` only for the `pnpm smoke:live` step. The job sets `environment.deployment: false`, so the GitHub Environment still scopes secrets and protection rules without creating Deployment records. Do not use `pull_request_target` for this workflow.

The hosted smoke workflow is fixed to the public disposable test board short link `hUaItfNq` and sets `TRELLO_LIVE_REQUIRE_PUBLIC_BOARD=1`, so it fails before identity output or writes if Trello no longer reports that board as public. It does not accept a board override, so a maintainer cannot accidentally publish a private board's identifiers through public Actions logs or summaries. A public board is acceptable for smoke testing when temporary artifact names and activity history can be visible, but public visibility does not remove the need for Trello credentials because the harness performs writes. For another disposable board, use the local command above and keep private-board output out of public logs and artifacts.

The broader `Live Trello Regression` workflow is manual-only and should be used for release candidates or focused live debugging, not as an ordinary PR gate. Configure a GitHub Environment named `live-regression` with:

| Secret | Description |
| --- | --- |
| `TRELLO_LIVE_REGRESSION_API_KEY` | Trello API key for a dedicated regression-test Trello member. |
| `TRELLO_LIVE_REGRESSION_TOKEN` | Trello token for that same member, with write access to the disposable regression board. |

The hosted regression workflow is fixed to the public disposable primary and secondary boards `hUaItfNq` and `r9BpowfZ` and sets `TRELLO_LIVE_REQUIRE_PUBLIC_BOARD=1`, so it fails before identity output or writes if Trello no longer reports either board as public. It accepts optional `domains` and `tools` inputs and uploads `reports/live-regression.json` when the command produces it. To use different boards, run the command locally and do not publish a report for a private board. The workflow also sets `environment.deployment: false` because live regression is secret-backed validation, not an app deployment. Fork pull requests must not receive Trello credentials; keep live regression on `workflow_dispatch` or another explicitly secret-backed workflow.

The `Release` workflow builds the published multi-architecture Docker image for `linux/amd64` and `linux/arm64` on pushes to `main` and `v*.*.*` tags. It can also be run manually from a branch with `push=false` to perform a no-push multi-platform validation before release-image changes merge. Leave `push=false` for dry runs; only use `push=true` when intentionally publishing to GHCR.

## Usage Examples

Once connected to an MCP client, ask for Trello actions in natural language:

For inspect-first multi-tool sequences with explicit proposal, approval, and
verification stages, follow the [workflow guide](docs/workflows.md).

```text
Show me my Trello boards.
Show me the lists on my job scout board.
Show me the cards in my "Today" list.
Create a card called "Review invoices" in the bookkeeping list.
Move this card to Done.
Archive the card about the old onboarding checklist.
Show the recent activity for this card.
Add a comment to this card saying the invoices are ready for review.
Edit this card comment to include the updated invoice total.
Add this public URL as an attachment to the card.
Upload the file invoice.pdf from my Trello upload folder to this card.
Show me the custom fields configured on this board.
Set this card's Priority custom field to the High option.
Clear this card's Estimate custom field.
```

The exact wording depends on your MCP client. The server can discover your boards and board lists first, then use those ids for card workflows.

## Large Trello Responses

Collection tools default to compact Trello reads so MCP clients do not receive unnecessarily large payloads. High-volume card, label, and action reads default to `limit: 50`; Trello caps these collection reads at `1000`.

Use `fields` to request only the properties needed for a workflow. Tools that validate object names, ids, or action types automatically add schema-required fields even when you request a smaller field set. Use `fields: "all"` only for detailed follow-up reads where the larger response is useful.

Use `since` and `before` on card collection and action tools to page through older or newer Trello objects. These cursors accept an ISO-8601 timestamp, a Trello/Mongo id, or `null` where Trello supports it. Action reads also expose zero-based `page` for Trello's action pagination.

Use `card_actions`, `board_actions`, `list_actions`, and `workspace_actions` for bounded activity audits. Set `filter: "commentCard"` to focus on comments, `filter: "all"` for broader activity, and combine `limit`, `since`, `before`, and `page` so board, list, card, or workspace histories stay small enough for MCP clients.

Member-returning tools default to compact member fields (`username,fullName,initials,avatarUrl`). Use member field inputs such as `fields`, `memberFields`, or `memberCreatorFields` when a workflow needs additional member profile properties.

## Search

Use `search` when a user gives a natural language term and you need to find matching cards or boards before taking action. It searches cards and boards by default, returns compact fields, and defaults to 10 results per resource type. Add `members` or `organizations` to `modelTypes` when member or workspace result types are useful.

Use `boardIds: "mine"` or specific board ids to narrow card and board search. Use `organizationIds` for workspace ids, plus `cardIds`, `partial`, `cardsPage`, and the per-type limit inputs when a query needs tighter scope or pagination. Use `search_members` for assignee lookup by name or username, especially when scoped by a board or workspace.

## Attachment Uploads

Public URL attachments work without extra setup. Local file uploads are implemented, but they are disabled by default because the MCP client asks the server process to read a file from the server's filesystem.

To enable `card_attachment_upload`, set `TRELLO_ATTACHMENT_UPLOAD_ROOT` to an absolute directory path the server may read. Upload tool `filePath` values can be relative to that directory, or absolute paths that still resolve inside it. The server resolves symlinks with `realpath`, rejects directories, and rejects files outside the configured root before it sends any Trello request.

For local stdio use:

```bash
TRELLO_ATTACHMENT_UPLOAD_ROOT=/Users/you/trello-uploads \
  TRELLO_API_KEY=your-key \
  TRELLO_TOKEN=your-token \
  TRANSPORT=stdio \
  node dist/index.js
```

For Docker, use the private HTTP `.env` file from the quick start, mount the upload directory into the container and set the root to the container path:

```bash
docker run --rm -p 127.0.0.1:3000:3000 \
  -v "$PWD/trello-uploads:/uploads:ro" \
  -e TRELLO_ATTACHMENT_UPLOAD_ROOT=/uploads \
  --env-file .env -e HOST=0.0.0.0 \
  ghcr.io/enthouan/trello-mcp:latest
```

MCP clients do not upload bytes directly through this tool; they provide a path that must exist on the server host or inside the container. For remote servers, copy or mount the file into `TRELLO_ATTACHMENT_UPLOAD_ROOT` first.

## Custom Fields

Custom field definitions live on Trello boards, and card values are exposed as card `customFieldItems`. Use `board_custom_fields` to discover board-level field definitions and their ids, `custom_field_options` to list dropdown/list options for a field, and `card_custom_field_items` to inspect values currently set on a card.

The write tool `card_custom_field_set` accepts one custom field at a time with a type-specific input shape:

| Custom field type | Input shape | Notes |
| --- | --- | --- |
| `text` | `{ "type": "text", "text": "Hello" }` | Plain text value. |
| `number` | `{ "type": "number", "number": "42" }` | Trello expects numbers as strings. |
| `date` | `{ "type": "date", "date": "2026-06-03T16:00:00.000Z" }` | Must be an ISO-8601 date/time string. |
| `checkbox` | `{ "type": "checkbox", "checked": true }` | The server sends Trello the string value Trello expects. |
| `list` | `{ "type": "list", "optionId": "<custom-field-option-id>" }` | Discover option ids with `board_custom_fields` or `custom_field_options`. |

Use `card_custom_field_clear` to clear an existing card custom field value. Trello clears custom field items with an empty PUT request shape rather than a DELETE request, so clearing is intentionally separate from setting values.

## Board Creation

`board_create` creates a new Trello board with `prefs_permissionLevel` defaulting to `private`. Pass `workspaceId` to place the board in a Trello workspace/organization and set `permissionLevel` explicitly only when you intend workspace-visible (`org`) or public (`public`) board visibility.

## API Coverage

See [docs/api-coverage.md](docs/api-coverage.md) for the Trello REST API group coverage matrix, deferred endpoint families, and current non-goals.

## Tool Catalog

This reference shows the default registration with both selectors unset. A
configured instance lists and accepts calls only for its selected tools.

All tools interact with Trello. The catalog describes each tool's effect and
what can happen when you call it again with identical arguments. Follow your
client's approval and retry policy. See the
[website catalog](https://trello-mcp.com/reference/tools/) for the full legend.

<!-- tools:start -->
**77 tools** are registered. Names, descriptions, key inputs, and behavior are generated from `allTools`. Each tool advertises an output schema and successful calls preserve formatted JSON text with validated structured content. Legacy clients receive one object-compatible `result` projection for non-object schema roots, including every `board_field_get` value.

| Name | When to use | Key inputs | Behavior |
| --- | --- | --- | --- |
| `auth_whoami` | Use as a read-only credential diagnostic to confirm which Trello member the configured API key and token authenticate as. | fields | Read-only |
| `auth_token_info` | Use as a read-only credential diagnostic to inspect the configured Trello token's owner, expiration, and permissions; it does not create, refresh, revoke, or manage tokens. | fields | Read-only |
| `list_boards` | Use first when the user has not provided a board, list, card id, or Trello URL; returns boards visible to the authenticated Trello member. | filter, fields | Read-only |
| `board_create` | Use when creating a new Trello board. Creates boards as private by default, can place them in a workspace with workspaceId, and only supports explicit private, workspace, or public visibility. | name, desc, workspaceId, permissionLevel | Additive · May change on repeat |
| `board_get` | Use when you need board details, common board preferences, or label names for a known Trello board before listing or summarizing it. | boardId, fields | Read-only |
| `board_field_get` | Use when you need one specific board field, such as prefs, labelNames, subscribed, name, description, or URL. | boardId, field | Read-only |
| `board_actions` | Use when auditing recent activity or comments across a board; use filter, limit, page, since, before, and fields to keep large histories bounded. | boardId, filter, fields, limit, since, before, page, member, memberFields, memberCreator, memberCreatorFields | Read-only |
| `board_lists` | Use when you need the lists on a known Trello board so you can find the right list id before listing or creating cards. | boardId, filter, fields | Read-only |
| `board_cards` | Use when you need cards across all lists on a known Trello board for personal planning, review, or summarization. | boardId, filter, fields, limit, since, before | Read-only |
| `board_custom_fields` | Use when inspecting custom field definitions on a known Trello board, including dropdown/list options when Trello returns them. | boardId | Read-only |
| `board_labels` | Use when discovering labels available on a board before creating or updating cards with labels. | boardId, limit, fields | Read-only |
| `board_members` | Use when you need the members who can access a known Trello board before assigning cards or reviewing collaboration; requires token visibility of private boards. | boardId, fields | Read-only |
| `board_memberships` | Use when you need board membership records, member roles, or permission context for a known Trello board; use the admins filter when checking board-admin-only operations. | boardId, filter, member, memberFields | Read-only |
| `list_workspaces` | Use first when the user asks to show Trello workspaces or needs to choose a workspace before drilling into its boards or members. | filter, fields, paidAccount | Read-only |
| `workspace_get` | Use when you need basic Trello workspace metadata, such as display name, description, URL, website, board ids, or preferences. | workspaceId, fields | Read-only |
| `workspace_boards` | Use when you need boards in a known Trello workspace so the user can drill into a workspace board. | workspaceId, filter, fields | Read-only |
| `workspace_members` | Use when you need members in a known Trello workspace before assignment, auditing, or permission review. | workspaceId, filter, fields | Read-only |
| `workspace_actions` | Use when auditing recent activity or comments across a Trello workspace; use filter, limit, page, since, before, and fields to keep large histories bounded. | workspaceId, filter, fields, limit, since, before, page, member, memberFields, memberCreator, memberCreatorFields | Read-only |
| `member_get` | Use after member search or board member listing to inspect a Trello member profile by id, username, or me before assignment or auditing. | memberId, fields | Read-only |
| `member_boards` | Use when you need boards associated with a known Trello member by id, username, or me; results are limited to boards visible to the configured token. | memberId, filter, fields | Read-only |
| `member_cards` | Use when you need cards assigned to a known Trello member by id, username, or me; private board cards require token access to those boards. | memberId, filter, fields, limit, since, before | Read-only |
| `member_workspaces` | Use when you need Trello workspaces associated with a known member by id, username, or me; workspace visibility and role permissions constrain results. | memberId, filter, fields, paidAccount | Read-only |
| `list_get` | Use when you need metadata for a known Trello list before creating cards in it or changing it. | listId, fields | Read-only |
| `list_create` | Use when creating a new Trello list on an existing board. | boardId, name, pos | Additive · May change on repeat |
| `list_update` | Use when renaming a Trello list, changing its position, or setting its archive state. | listId, name, closed, pos | May overwrite or remove · May change on repeat |
| `list_archive` | Use when archiving or unarchiving a Trello list while keeping its cards recoverable. | listId, closed | May overwrite or remove · No added effect on repeat |
| `list_move_to_board` | Move an existing list and its cards to another board, changing who can access them. Use list_update to reorder within the current board. | listId, boardId | May overwrite or remove · May change on repeat |
| `list_actions` | Use when auditing recent activity or comments for a list; use filter, limit, page, since, before, and fields to keep large histories bounded. | listId, filter, fields, limit, since, before, page, member, memberFields, memberCreator, memberCreatorFields | Read-only |
| `card_get` | Use when you need the current details of one Trello card by id, short link, or URL before editing or summarizing it. | cardId, fields | Read-only |
| `card_board` | Use when you need the board relationship for a known Trello card before moving, labeling, or summarizing its context. | cardId, fields | Read-only |
| `card_list` | Use when you need the current list relationship for a known Trello card before moving or reporting its status. | cardId, fields | Read-only |
| `card_labels` | Use when listing the labels currently applied to a card, including label ids for add/remove workflows. | cardId | Read-only |
| `list_cards` | Use when you need cards in a specific Trello list; use limit, since, before, and fields to keep large lists small. | listId, filter, fields, limit, since, before | Read-only |
| `card_create` | Use when the user asks to create a new Trello card in a known list; accepts title, description, due date, members, and labels. | listId, name, desc, due, pos, memberIds, labelIds | Additive · May change on repeat |
| `card_update` | Use when changing card metadata such as title, description, due date, due completion, or archive state without moving it. | cardId, name, desc, due, dueComplete, closed | May overwrite or remove · No added effect on repeat |
| `card_due_date_set` | Use when setting, clearing, or marking completion of a card due date without changing other card metadata. Provide at least one of due or dueComplete. | cardId, due, dueComplete | May overwrite or remove · No added effect on repeat |
| `card_position_set` | Use when changing only a card's position within its current list; use card_move when changing lists or boards too. | cardId, pos | May overwrite or remove · May change on repeat |
| `card_cover_set` | Use when setting a card cover to an existing attachment id, changing cover display size, or clearing the current attachment cover. | cardId, attachmentId, size, brightness | May overwrite or remove · No added effect on repeat |
| `card_label_create_and_add` | Create a new board label and apply it to this card. Use card_label_add for an existing label; repeating this creation can create duplicates. | cardId, name, color | Additive · May change on repeat |
| `card_delete` | Use only when the user explicitly asks to permanently delete a Trello card; archive instead for reversible removal. | cardId | May overwrite or remove · No added effect on repeat |
| `card_move` | Use when moving a card to another list, another board, or a different position; this is distinct from general card metadata updates. | cardId, listId, boardId, pos | May overwrite or remove · May change on repeat |
| `card_archive` | Use when the user wants to archive or unarchive a card while keeping it recoverable; do not use for permanent deletion. | cardId, closed | May overwrite or remove · No added effect on repeat |
| `card_attachments` | Use when listing files or links attached to a card, optionally narrowed by Trello attachment fields or filter. | cardId, fields, filter | Read-only |
| `card_attachment_get` | Use when inspecting one existing card attachment by attachment id, including upload metadata when Trello returns it. | cardId, fields, attachmentId | Read-only |
| `card_attachment_add_url` | Use when attaching an existing public URL to a card; this does not upload local files. | cardId, url, name, setCover | May overwrite or remove · May change on repeat |
| `card_attachment_upload` | Read a server-local file inside TRELLO_ATTACHMENT_UPLOAD_ROOT and transmit its contents to Trello as a new card attachment. Disabled unless that root is configured; repeated uploads can create duplicates. Use card_attachment_add_url for public links. | cardId, filePath, name, mimeType, setCover | May overwrite or remove · May change on repeat |
| `card_attachment_delete` | Permanently delete an attachment from a card, including Trello's stored file for uploads. This cannot be undone; use card_cover_set to clear a cover without deleting its attachment. | cardId, attachmentId | May overwrite or remove · No added effect on repeat |
| `card_checklists` | Use when viewing all checklists and checklist items currently on a card. | cardId | Read-only |
| `card_checklist_create` | Use when adding a new checklist to an existing card, optionally copied from another checklist. | cardId, name, sourceChecklistId | Additive · May change on repeat |
| `card_checklist_update` | Use when renaming a Trello card checklist or changing the checklist's position on its card. Provide at least one of name or pos. | checklistId, name, pos | May overwrite or remove · May change on repeat |
| `card_checklist_delete` | Permanently delete a checklist and all its items from a card. This cannot be undone; use card_checklist_item_delete to remove only one item. | cardId, checklistId | May overwrite or remove · No added effect on repeat |
| `card_checklist_item_create` | Use when adding a new item to an existing Trello checklist on a card. | checklistId, name, pos, checked, due, dueReminder, memberId | Additive · May change on repeat |
| `card_checklist_items` | Use when listing the items in one Trello checklist, including complete and incomplete items by default. | checklistId, filter, fields | Read-only |
| `card_checklist_item_update` | Use when editing a Trello card checklist item text, due date, member assignment, completion state, checklist, or position. | cardId, checkItemId, name, state, checklistId, pos, due, dueReminder, memberId | May overwrite or remove · May change on repeat |
| `card_checklist_item_set_checked` | Use when checking or unchecking a Trello card checklist item without changing other item fields. | cardId, checkItemId, checked | May overwrite or remove · No added effect on repeat |
| `card_checklist_item_move` | Use when moving a Trello checklist item to another checklist on the same card or to a different position. | cardId, checkItemId, checklistId, pos | May overwrite or remove · May change on repeat |
| `card_checklist_item_delete` | Permanently delete one checklist item. This cannot be undone; use card_checklist_item_set_checked to mark completion while keeping the item. | cardId, checkItemId | May overwrite or remove · No added effect on repeat |
| `card_custom_field_items` | Use when reading all custom field item values currently set on a Trello card. | cardId | Read-only |
| `card_custom_field_set` | Set or replace one card custom field value, using the existing definition's type from custom_field_get. Use custom_field_options to find list option ids and card_custom_field_clear to remove a value. | cardId, customFieldId, type, text, number, date, checked, optionId | May overwrite or remove · No added effect on repeat |
| `card_custom_field_clear` | Clear one card's custom field value without deleting the board's field definition. Restoring it requires setting the previous value with card_custom_field_set. | cardId, customFieldId | May overwrite or remove · No added effect on repeat |
| `card_members` | Use when listing members assigned to a card; requires token access to the card's board. Use fields to keep member output small. | cardId, fields | Read-only |
| `card_member_add` | Use when assigning a Trello member to a card by member id; requires write access to the card's board and a member who can be assigned to that board. | cardId, memberId | Additive · May change on repeat |
| `card_member_remove` | Use when unassigning a Trello member from a card by member id; requires write access to the card's board. | cardId, memberId | May overwrite or remove · No added effect on repeat |
| `card_comment_add` | Add a new comment to a Trello card and return its comment action. Repeating the call creates another comment; use card_comment_update to edit an existing comment. | cardId, text | Additive · May change on repeat |
| `card_comment_update` | Use when editing the text of an existing Trello card comment by its comment action id. | actionId, text | May overwrite or remove · No added effect on repeat |
| `card_comment_delete` | Permanently delete a card comment by its action id. This cannot be undone; use card_comment_update to edit the text instead. | actionId | May overwrite or remove · No added effect on repeat |
| `card_actions` | Use when auditing recent activity or comments for a card; use filter, limit, page, since, before, and fields to page large histories. | cardId, filter, fields, limit, since, before, page, member, memberFields, memberCreator, memberCreatorFields | Read-only |
| `label_get` | Use when you need the current name, color, or board for a specific Trello label before editing it. | labelId | Read-only |
| `label_create` | Use when creating a new reusable label on a Trello board before applying it to cards. | boardId, name, color | Additive · May change on repeat |
| `label_update` | Use when renaming a Trello label or changing its color without changing any card assignments. | labelId, name, color | May overwrite or remove · No added effect on repeat |
| `label_delete` | Use only when explicitly asked to permanently delete a board label, removing it from every card using it. Use card_label_remove to unassign it from just one card while preserving the label. | labelId | May overwrite or remove · No added effect on repeat |
| `card_label_add` | Use when applying an existing Trello label to a card by label id. | cardId, labelId | Additive · May change on repeat |
| `card_label_remove` | Use when removing an existing Trello label from a card by label id. | cardId, labelId | May overwrite or remove · No added effect on repeat |
| `custom_field_get` | Use when you need one Trello custom field definition by id, including its type and any dropdown/list options Trello returns. | customFieldId | Read-only |
| `custom_field_options` | Use when listing the available options for a Trello dropdown/list custom field before setting a card list custom field value. | customFieldId | Read-only |
| `search` | Search Trello and return grouped cards, boards, members, and workspaces visible to the token. Defaults to cards and boards; scope and limit results, and use cardsPage for card pagination. Use search_members for a focused member lookup. | query, modelTypes, boardIds, organizationIds, cardIds, cardFields, boardFields, memberFields, organizationFields, cardsLimit, boardsLimit, membersLimit, organizationsLimit, cardsPage, partial, includeCardBoard, includeCardList, includeCardMembers, includeBoardOrganization | Read-only |
| `search_members` | Use when looking up Trello members by name or username, optionally scoped to a board or workspace; scoped searches require token access to that board or workspace. | query, limit, boardId, organizationId, onlyOrgMembers | Read-only |
<!-- tools:end -->

Regenerate the catalog with:

```bash
corepack pnpm docs:tools
```

## Architecture

Read [How trello-mcp works](docs/how-it-works.md) for the complete request
lifecycle, transport and credential boundaries, HTTP sessions, validation,
rate limiting, retries, and result handling.

```text
MCP client
  -> stdio or Streamable HTTP transport
  -> MCP server and tool registry
  -> Trello tool handlers
  -> Trello REST client
  -> Trello REST API
```

- `src/index.ts` starts stdio or HTTP transport.
- `src/server.ts` creates the MCP server and registers tools.
- `src/http-auth.ts` enforces the configured `MCP_AUTH_TOKEN` bearer check on HTTP MCP requests.
- `src/trello/auth.ts` defines the read-only `auth_whoami` and `auth_token_info` credential diagnostics.
- `src/trello/client.ts` owns Trello HTTP requests, auth query parameters, retries, and response parsing.
- `src/trello/boards.ts` defines board discovery and board-level list, card, label, member, and custom field tools.
- `src/trello/workspaces.ts` defines workspace discovery, metadata, board, and member tools.
- `src/trello/members.ts` defines member profile, board, card, and workspace lookup tools.
- `src/trello/lists.ts` defines list create, inspect, update, archive, and move tools.
- `src/trello/cards.ts` defines card tools, including attachment, checklist, member, comment, action, and card custom field item helpers.
- `src/trello/labels.ts` defines label CRUD and card label assignment tools.
- `src/trello/custom-fields.ts` defines custom field definition and option lookup tools.
- `src/trello/search.ts` defines search tools for cards, boards, members, and workspaces.
- `src/trello/fields.ts` defines shared Trello field list validation helpers.
- `src/trello/types.ts` contains Trello response schemas.
- `src/utils/*` contains logging, error mapping, pagination, and tool registration helpers.

## Security Notes

- Trello credentials stay in your environment or MCP client config.
- Logs redact `TRELLO_API_KEY`, `TRELLO_TOKEN`, `MCP_AUTH_TOKEN`, authorization headers, and common key/token fields.
- Trello API requests use HTTPS.
- Direct HTTP binds to loopback by default. For remote access, set `MCP_AUTH_TOKEN` and use HTTPS. Add each trusted remote browser client's exact origin to `MCP_ALLOWED_ORIGINS`.
- HTTP `/mcp` also validates the `Host` header before reading request bodies. It permits loopback names and the concrete configured bind host. For direct DNS/LAN access on a wildcard bind, or when a trusted reverse proxy rewrites `Host`, list the exact hostname or IP address in `MCP_ALLOWED_HOSTS`; `X-Forwarded-Host` is not trusted.
- Local file attachment uploads are disabled unless `TRELLO_ATTACHMENT_UPLOAD_ROOT` is configured; upload paths are restricted to that directory.
- Tests use mocks and injected fetchers instead of live Trello calls.
- Do not publish `.env` files or paste tokens into issues and PRs.

## Security, Privacy, And Support

- See [SECURITY.md](SECURITY.md) for supported versions, vulnerability reporting, credential-handling expectations, and threat-model notes.
- See [PRIVACY.md](PRIVACY.md) for self-hosted data handling, external services, and public issue privacy guidance.
- See [SUPPORT.md](SUPPORT.md) for support channels, boundaries, and useful bug report context.

## Development

Install dependencies:

```bash
corepack enable
corepack prepare pnpm@10.34.1 --activate
corepack pnpm install --frozen-lockfile
```

Rebuild the project from scratch:

```bash
corepack pnpm build:clean
```

Run the local checks:

```bash
corepack pnpm verify
```

Run the coverage gate:

```bash
corepack pnpm verify:coverage
```

Run the opt-in live Trello smoke test:

```bash
TRELLO_LIVE_SMOKE=1 \
TRELLO_LIVE_SMOKE_BOARD_ID=your-disposable-board-id-or-short-link \
TRELLO_API_KEY=your-api-key \
TRELLO_TOKEN=your-token \
corepack pnpm smoke:live
```

Run locally in watch mode:

```bash
TRELLO_API_KEY=your-key TRELLO_TOKEN=your-token corepack pnpm dev
```

Build the Docker image locally:

```bash
corepack pnpm docker:build
```

## Codex Cloud Environments

Codex Cloud tasks run a setup script before the agent starts, and can run an optional maintenance script when a cached container resumes on a task branch. Use these repository scripts in the Codex environment settings:

```bash
./scripts/codex/setup.sh
```

```bash
./scripts/codex/maintenance.sh
```

The setup script enables Corepack, activates the pinned pnpm version, installs dependencies with `--frozen-lockfile` when `pnpm-lock.yaml` exists, and runs `pnpm typecheck`. The maintenance script repeats dependency sync and typecheck for cached containers so branch changes do not use stale dependencies.

## Troubleshooting

Start with the complete [troubleshooting guide](docs/troubleshooting.md) for a
boundary-by-boundary diagnosis of startup, stdio, HTTP sessions, Docker,
Trello API, rate-limit, and attachment failures.

### The server starts but my MCP client does not show tools

- Confirm the client is using the right transport.
- For stdio, set `TRANSPORT=stdio`.
- For HTTP, point the client to `/mcp`, not `/healthz` or `/readyz`.
- Follow the client-specific restart or reload step in the
  [Set up your MCP client guide](docs/client-setup.md).

### Trello says the credentials are invalid

- Run the `auth_whoami` and `auth_token_info` tools from your MCP client to confirm the authenticated member and the token's expiration and permissions.
- Confirm the token was generated from the same Power-Up/API key.
- Regenerate the token if it was revoked.

### Docker Compose cannot find `.env`

- Copy `.env.example` to `.env`.
- Fill in `TRELLO_API_KEY` and `TRELLO_TOKEN`.
- Keep `.env` uncommitted.

### I hit Trello rate limits

- The client uses a token-bucket limiter before each Trello request. `TRELLO_RATE_LIMIT_CAPACITY` controls how many requests can run in one bucket window, and `TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS` controls how often the bucket refills.
- When Trello returns HTTP `429`, the client retries with exponential backoff. `TRELLO_RETRY_MAX_ATTEMPTS` controls the total request attempts, `TRELLO_RETRY_BASE_DELAY_MS` controls the starting delay and jitter range, and `TRELLO_RETRY_MAX_DELAY_MS` caps each retry wait.
- At `LOG_LEVEL=debug`, token-bucket waits are logged as `trello rate limit wait`. HTTP `429` retries are logged as `trello request rate limited; retrying` at warn level. These logs include safe metadata such as method, resource type, resource id, attempt, max attempts, status code, and wait duration; they do not include Trello credentials, full URLs, query strings, or raw request paths.
- First narrow the prompt or workflow: target one board or list, request only needed fields, use `limit`, `since`, `before`, and `page` where available, and avoid asking an LLM to inspect every card when a smaller search or filtered read will work.
- If large workflows still wait too often, tune cautiously. For a shared token or automation that should be gentler, lower the bucket:

```bash
TRELLO_RATE_LIMIT_CAPACITY=50
TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS=10000
```

- For a deliberately large, user-triggered workflow, you can allow more retries without increasing the request bucket:

```bash
TRELLO_RETRY_MAX_ATTEMPTS=5
TRELLO_RETRY_BASE_DELAY_MS=250
TRELLO_RETRY_MAX_DELAY_MS=5000
```

- Avoid raising `TRELLO_RATE_LIMIT_CAPACITY` aggressively unless you understand the Trello account and token's real workload. Higher capacity can make a broad LLM-driven workflow hit Trello's server-side limits faster.
- Wait a few minutes before retrying a workflow after repeated `429` responses.

## Contributing

PRs are welcome. Keep changes focused, add tests for behavior changes, and avoid
committing secrets or local build and test output. When canonical documentation
or public tool data changes, run `corepack pnpm docs:tools` and include the
legitimate checked-in generated documentation mirrors.

Before opening a PR, run:

```bash
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm build
corepack pnpm test
```

## License

MIT License. See [LICENSE](./LICENSE).

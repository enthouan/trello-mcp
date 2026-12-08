# Contributing

## Local checks

Use Node.js 24.x with the pinned pnpm version from `package.json`.

```bash
corepack enable
corepack prepare pnpm@10.34.1 --activate
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm build
corepack pnpm test:coverage
corepack pnpm exec playwright install --with-deps chromium webkit
corepack pnpm website:check
```

Build before running the tests. The transport suite launches `dist/index.js`
and intercepts Trello requests in the child process.

## Documentation website

The public documentation site uses Astro Starlight under `website/`. Canonical
long-form project documentation remains in `docs/`; the checked-in website
copies and tool catalog are generated deterministically.

```bash
corepack pnpm docs:tools
corepack pnpm website:dev
```

Every website build targets the canonical origin `https://trello-mcp.com/` and
includes production canonical metadata. To inspect the built artifact locally:

```bash
corepack pnpm website:build
corepack pnpm website:preview
```

Cloudflare Pages should run `(git fetch --unshallow || true) && pnpm website:build`
and publish `website/dist`. The unshallow fetch restores the full history that
Cloudflare's latest-commit clone omits, so Starlight's "Last updated" dates stay
per page. The canonical URL is built in, so no website environment
variable is required.

The normal pull-request gate runs the complete browser suite in Chromium plus a
focused desktop-light homepage smoke check in WebKit, with screenshots retained
only on failure. Run `corepack pnpm website:visual` for the smaller desktop/mobile,
light/dark design matrix, or `corepack pnpm website:lighthouse` when a release or
substantial layout change needs an explicit performance audit.

Before changing generated website pages, update their canonical source or
`src/trello/tools.ts`, then run `corepack pnpm docs:tools`. Use
`corepack pnpm docs:check` to confirm the generated output is current.

The Docker MCP Registry fallback catalog is generated separately from the same
`allTools` registry. Its initial profile contains every runtime tool except the
server-local attachment upload that the Registry configuration cannot support:

```bash
corepack pnpm registry:tools
corepack pnpm registry:tools:check
```

Commit `servers/trello-mcp/tools.json` whenever regeneration changes it. This
compact Registry profile does not change the complete runtime tool catalog in
the README or documentation website.

For the selected submission path, requirements snapshot, and downstream issue
boundaries, see the [Docker MCP Registry readiness audit](https://github.com/enthouan/trello-mcp/blob/main/docs/registry-readiness.md).
For the Glama listing path, current indexing and scoring requirements, and
downstream boundaries, see the [Glama MCP registry readiness audit](https://github.com/enthouan/trello-mcp/blob/main/docs/glama-readiness.md).


## Codex cloud setup

When configuring a Codex cloud environment, use:

- Setup script: `./scripts/codex/setup.sh`
- Maintenance script: `./scripts/codex/maintenance.sh`

The setup script prepares pnpm and installs dependencies for a fresh container. The maintenance script is intentionally similar but is meant for cached containers that resume on a newer task branch. Both scripts use `--frozen-lockfile` once `pnpm-lock.yaml` exists and fall back to `pnpm install` until the first lockfile can be generated.

## Tool module pattern

Each Trello domain module exports an array of `defineTool(...)` definitions. Keep schemas close to handlers, parse all Trello responses with shared schemas from `src/trello/types.ts`, and let `src/trello/client.ts` be the only place that calls `fetch`.

Give every tool all four MCP behavior hints. Review what the operation can do across its accepted arguments, including what an identical repeat call can change. Reads explicitly use `destructiveHint: false` and `idempotentHint: true`. Every tool communicates with Trello and uses `openWorldHint: true`. Run `corepack pnpm docs:tools` after changing annotations.

## Pull requests

Keep changes small, include deterministic tests for error paths, and do not include secrets in issues, pull requests, logs, fixtures, commits, screenshots, or generated docs.

## Security-sensitive reports

Follow [SECURITY.md](SECURITY.md) for vulnerabilities or reports that need private details. Do not post Trello API keys, Trello tokens, `MCP_AUTH_TOKEN` values, authorization headers, private board or card data, credential-bearing URLs, raw environment dumps, unredacted logs, or sensitive local file paths in public issues or pull requests.

## Releases

Prepare release metadata on a branch from `origin/main`, merge it through a
reviewed release PR after the required checks pass, and verify that the
post-merge `main` Release workflow succeeds. Then create and push an annotated
`vX.Y.Z` tag that points at the merged `origin/main` release commit. Do not move
or retag old releases.

The release workflow publishes Docker images to GHCR with these tag conventions:

| Tag | Meaning |
| --- | --- |
| `latest` | Current `main` branch image. |
| `X.Y` | Moving minor-line tag for the newest patch in that release line. |
| `X.Y.Z` | Exact release image for the pushed `vX.Y.Z` tag. |
| `sha-<commit>` | Commit image alias; stable releases can repair it to the verified release digest. |

Stable tag releases also publish `server.json` to the official MCP Registry
after verifying the exact public image and offline stdio tool discovery. Bump
the manifest version and image identifier with `package.json`, and run
`corepack pnpm registry:check` before opening the release PR. The Registry job
uses GitHub OIDC and verifies the full production payload. Existing release
images are verified and reused on reruns.

Use the [image trust and read-only verification guide](https://github.com/enthouan/trello-mcp/blob/main/docs/mcp-registry.md#image-trust-and-verification)
to inspect existing artifacts with `corepack pnpm image:verify`. Retain SBOM
and maximum-mode provenance production, immutable-image reuse, and release-only
gates. Never pass credentials through Docker build arguments or image environment
layers. Maintainer GHCR signing is explicitly deferred under #61; enabling it
requires a reviewed trust policy and owner approval.

Follow the [official MCP Registry release and recovery guide](https://github.com/enthouan/trello-mcp/blob/main/docs/mcp-registry.md)
and the [repository release skill](https://github.com/enthouan/trello-mcp/blob/main/.agents/skills/trello-mcp-release/SKILL.md).
A release is complete only after the image and Registry jobs succeed, the exact
live Registry entry matches the manifest, and the GitHub Release exists.

Report Docker Hub separately. After a stable release tag passes the GHCR image
checks, the `publish` job pushes that digest to Docker Hub under the exact
version. The `Release` workflow publishes `latest` on both registries from
`main`. Manual runs of `dockerhub.yml` on `main` preview exact version tags. For a failed tag run or an emergency historical backfill,
follow the [Docker Hub publishing runbook](https://github.com/enthouan/trello-mcp/blob/main/docs/dockerhub.md).

# Publishing images to Docker Hub

For `latest` and published exact release tags (`X.Y.Z`), `docker.io/enthouan/trello-mcp` and `ghcr.io/enthouan/trello-mcp` serve the same multi-platform image index after publication. Compose and the official MCP Registry use GHCR.

| Tag | Docker Hub | GHCR |
| --- | --- | --- |
| `X.Y.Z` | Immutable copy of the verified release index | Exact release |
| `latest` | Published `main` build, copied by digest from GHCR | Published `main` build |
| `X.Y`, `sha-<commit>`, `main-sha-<commit>` | Unpublished | Minor line, commit alias, and main build when a stable release owns the commit alias |

## Enable the destination

Provision the `dockerhub` GitHub Actions environment with owner authorization before merging a workflow that references it. GitHub can implicitly create a missing environment without protection rules. [GitHub environment management](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

1. Sign in with the existing personal Docker account **enthouan**, confirm control of the namespace and provision or verify the public **trello-mcp** repository. Confirm its name, namespace and public visibility independently using the [anonymous repository endpoint](https://hub.docker.com/v2/namespaces/enthouan/repositories/trello-mcp). An anonymous 404 cannot establish ownership.
2. Inspect existing environments, queued or waiting Release runs, and Docker Hub deployments in `enthouan/trello-mcp`. Create `dockerhub` explicitly. If it already exists, verify ownership, settings and deployment history with the owner before changing it.
3. Select **Selected branches and tags** (`custom_branch_policies=true`, `protected_branches=false`). Set one **Branch** rule for `main` and one **Tag** rule for `v*.*.*`. Verify the types and patterns, disabled administrator bypass, empty required reviewers, and absence of a wait timer or custom protection apps. Leave the environment variable `DOCKERHUB_ALLOW_MANUAL_RECOVERY` unset. When upgrading the existing tag-only environment, add the branch rule **after** the new publishing workflow lands on protected `main`, as described under [cutover](#cutover-history-and-rollback). [GitHub environments API](https://docs.github.com/en/rest/deployments/environments)
4. After verifying those protections, set the environment variable `DOCKERHUB_CONFIRMED_REPOSITORY=docker.io/enthouan/trello-mcp`. Privately set the environment secrets `DOCKERHUB_USERNAME` for the `enthouan` account and `DOCKERHUB_TOKEN` from the owner's approved secret manager. Use secure stdin or the hidden prompt from `gh secret set DOCKERHUB_TOKEN --repo enthouan/trello-mcp --env dockerhub` and the equivalent command for the username. Keep secret values out of shell arguments, files, logs and chat. [GitHub CLI secret entry](https://cli.github.com/manual/gh_secret_set)

   GitHub does not return stored secret values. If the original token is unavailable, obtain owner authorization for a replacement on the same account with **None / No expiration**, **Repository Read & Write**, no Delete and Cloud Sandboxes off. Verify the token name, access and expiration in Docker's token list before retrying a creation request with an uncertain result. [GitHub environment secrets](https://docs.github.com/en/rest/actions/secrets#get-an-environment-secret) · [Docker token settings](https://docs.docker.com/security/access-tokens/personal-access-tokens/)

5. Read back the variable value and both secret names at environment scope, verify there are zero repository-level `DOCKERHUB_*` secrets or variables, and have the owner confirm provisioning. A `publish=false` recovery preview skips the writer. Confirm the credentials end to end by verifying the first authorized publication against GHCR.
6. Keep the public Docker Hub overview in sync with the [reviewed overview text](dockerhub-overview.md). Obtain separate approval for overview changes and verify the public text and links after saving.

For routine token rotation, update the environment secret and verify access with the replacement before revoking the superseded token. Revoke a compromised token promptly. During cutover, check which environments still depend on the old credential before retiring it.

## Cutover history and rollback

The `v1.0.3`–`v1.0.5` tags predate Docker Hub publication. Those images were published from reviewed `main`. GitHub retains four deployment records from those runs. The former publishing environment has been removed. [Backfill verification](https://github.com/enthouan/trello-mcp/issues/250#issuecomment-7140022645) · [Historical deployment](https://api.github.com/repos/enthouan/trello-mcp/deployments/8036284496)

GitHub permits reruns for 30 days after a run starts and uses the original commit and ref. Six `Release` runs on `main` from November 15–17, 2026 used the old workflow, which assigned GHCR `latest` without checking the branch tip. Avoid rerunning those image jobs during their retry windows. The last such run's retry window closes on **December 17, 2026 at 22:54:25 UTC** (23:54:25 Paris time). From #256 until #269, the image job checked the branch tip but allowed two runs for the same commit to promote in either order. Once #269 lands, their original commits are behind `main` and their image jobs skip promotion. [Last affected run](https://github.com/enthouan/trello-mcp/actions/runs/44194517453) · [Original workflow](https://github.com/enthouan/trello-mcp/blob/864a7caea3d2e809911b4295fa56a5296bcce398/.github/workflows/release.yml#L102) · [GitHub rerun semantics](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Merge the workflow update before enabling Docker Hub deployments from `main`. To rule out a later retry of any of those six runs, enable the branch rule after the December 17 cutoff. At activation:

1. Inspect queued, waiting and in-progress publishers, including reruns started before the cutoff. Finish or cancel any historical job that can still write either `latest` tag.
2. Verify GHCR `latest` against the digest from the successful `Release` image job for the intended `main` build. If they differ, run the current `Release` workflow on `main` with publishing enabled and verify the resulting digest.
3. Add the exact `main` branch rule alongside the existing tag rule. If the environment blocked the Docker Hub job for that digest, rerun the failed job. Compare both public digests using the commands below.

For tags whose workflows promoted stable releases to `latest`, or used the former environment, use the current [exact-version recovery procedure](#emergency-manual-publication).

For a rollback, drain or cancel pending publishers first. Before restoring the former workflow, remove the `main` branch rule and verify the tag-only policy, confirmed repository variable and credentials. Restoring a stable digest to Docker Hub `latest` changes what users pull and requires a separate decision.

## Main builds and `latest`

Ordinary pushes to `main` start `Release`. Both the GHCR and Docker Hub publishers require GitHub to report branch protection or a ruleset on `main` before writing a main image. For an eligible Dependabot merge made with `GITHUB_TOKEN`, the merge workflow explicitly dispatches `Release` on `main` with `push=true` and the full squash commit in `target_sha`. The dispatch ref selects the workflow implementation. The target selects the source for the image and must be on the first-parent history of upstream `main`. Manual dispatch defaults to a dry run with `push=false`. [GitHub workflow trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow)

New main builds set the OCI version to `latest` on both the image index and the two platform images. Earlier main indexes can carry `sha-<commit>` as their version. Their digest and platform labels still identify the original build. The GHCR image job promotes only a build of the current remote `main` commit. Multiple runs can build that same commit, so it also checks the `Release` run number before promoting. A retry keeps its original run number. If a higher-numbered run already published a digest for that commit, the older run skips promotion and emits no digest for Docker Hub. [GitHub Actions variables](https://docs.github.com/en/actions/reference/workflows-and-actions/variables#default-environment-variables)

Once GHCR promotes the build to `latest` and verifies its digest, the Docker Hub publisher uses that exact GHCR index as its source. The Docker Hub job shares the `release-${{ github.repository }}` concurrency group with the GHCR image job through copy and read-back. Before writing, it confirms that the commit is still on protected `main` and GHCR `latest` still serves its digest. A newer merge can be building or have failed while GHCR continues to serve the earlier digest. The earlier run can still copy that digest. If GHCR has promoted a newer commit or another build of the same commit, the superseded run skips the write. The registries can briefly differ during the copy. After successful publication, an anonymous read of `docker.io/enthouan/trello-mcp:latest` must return the same index digest as `ghcr.io/enthouan/trello-mcp:latest`.

Compare the published index digests with Docker Buildx:

```bash
set -o pipefail
for image in ghcr.io/enthouan/trello-mcp docker.io/enthouan/trello-mcp; do
  docker buildx imagetools inspect --raw "$image:latest" | shasum -a 256 || exit 1
done
```

To investigate a mismatch, find the `Release` run that promoted the digest currently served by GHCR `latest`. If its Docker Hub job failed, rerun that job. If GHCR has since promoted a different digest, follow the run that published it. Stable release runs and historical recovery write only their exact version tags.

### Dependabot merge and publishing recovery

The read-only policy accepts a single signed Dependabot head commit from this repository when every member of the update is classified as a patch or minor. Dependabot’s metadata action reads the first commit. A later human edit or a change to the eligibility workflow itself therefore needs maintainer review. The coordinator starts on workflow completions for `dependabot/**` head branches. From the trusted default branch, it verifies the PR author and repository, the policy result and the `check`, `docker` and `smoke` jobs for the exact PR head. Dependabot's smoke job runs offline. Each completion gives the workflow another opportunity to evaluate the PR, whichever check finishes last. The merge still requires a fresh branch and resolved conversations. Major and unclassified updates remain manual. [GitHub workflow completion events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)

**If a CI retry succeeds and the PR stays open**, inspect the latest `Build and Test` attempt for the current PR head. The coordinator requires successful `check` and `docker` jobs together in that attempt’s API response. GitHub can include earlier successful jobs in a partial retry. If either result is missing, rerun **all jobs** in that PR’s latest `Build and Test` run. Its completion triggers a fresh check of the policy, CI and smoke results. [GitHub rerun behavior](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) · [Jobs for a run attempt](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt)

Set `PR_HEAD_SHA` to the open PR’s full head SHA. Look up its latest CI run, then use the returned `databaseId` and `attempt` for the job lookup.

```bash
gh run list --repo enthouan/trello-mcp --workflow build-and-test.yml --event pull_request \
  --commit "$PR_HEAD_SHA" --limit 1 --json databaseId,attempt,headSha,status,url
gh api --paginate "repos/enthouan/trello-mcp/actions/runs/$BUILD_RUN_ID/attempts/$ATTEMPT/jobs" \
  --jq '.jobs[] | select(.name == "check" or .name == "docker") | {name,head_sha,conclusion}'
```

If a required job is missing, run `gh run rerun "$BUILD_RUN_ID" --repo enthouan/trello-mcp` to retry the complete CI workflow.

If the squash merge succeeded but dispatch failed, recover the **merged commit** from GitHub. Confirm the PR targeted this repository's protected `main` and inspect any existing Release runs before dispatching. Set `PR` to the merged PR number in an authenticated maintainer shell.

```bash
set -euo pipefail
repo=enthouan/trello-mcp
sha=$(gh pr view "$PR" --repo "$repo" --json state,baseRefName,mergeCommit \
  --jq 'select(.state == "MERGED" and .baseRefName == "main") | .mergeCommit.oid')
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
gh workflow run release.yml --repo "$repo" --ref main -f push=true -f target_sha="$sha"
```

An older target can publish its own `sha-<commit>` image. If a verified stable release already owns that commit tag and the main build still needs an image, Release uses `main-sha-<commit>` for the main build. Only the current main tip can promote its build to GHCR `latest`. A repeated publication reuses a verified matching image. If GHCR already serves the target digest as `latest`, the image job also reads Docker Hub anonymously. A matching tag and complete verified graph on Docker Hub finish the run without a new deployment. A different digest or confirmed missing tag, manifest or blob sends the digest to the Docker Hub writer for rechecking and repair. An ambiguous read or invalid graph fails the image job. If GHCR promotion already succeeded and only Docker Hub failed, identify the Release that owns the current GHCR digest. Set `RUN_ID` to that run and `DOCKERHUB_JOB_ID` to the failed job ID returned by the first command.

```bash
gh run view "$RUN_ID" --repo enthouan/trello-mcp --json jobs \
  --jq '.jobs[] | select(.name == "dockerhub / latest") | {databaseId, conclusion, url}'
gh run rerun --repo enthouan/trello-mcp --job "$DOCKERHUB_JOB_ID"
```

### Validate the first hosted bot publication

GitHub Actions [merged #287](https://github.com/enthouan/trello-mcp/pull/287) and [dispatched Release](https://github.com/enthouan/trello-mcp/actions/runs/53032763529) for the squash commit. The [Docker Hub job](https://github.com/enthouan/trello-mcp/actions/runs/53032763529/job/164213810639) verified the mirrored digest. [Issue #276](https://github.com/enthouan/trello-mcp/issues/276) records the matching index and platform digests.

For a new check, select a Dependabot squash that still owns `latest`. Record the PR and head SHA, merge workflow run, squash SHA, dispatched Release run and publishing job URL. Check that the Release image job selected that squash SHA and record its verified digest. If a newer build owns `latest`, verify that build separately.

With `sha` set to the full squash SHA and `expected` set to the complete `sha256:…` index digest reported by the successful image job, use an empty Docker configuration for anonymous reads. Check the raw index bytes, revision annotation and both published platform manifests on each registry.

```bash
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export DOCKER_CONFIG="$scratch"
for image in ghcr.io/enthouan/trello-mcp docker.io/enthouan/trello-mcp; do
  docker buildx imagetools inspect --raw "$image:latest" > "$scratch/index"
  actual="sha256:$(shasum -a 256 < "$scratch/index" | cut -d' ' -f1)"
  test "$actual" = "$expected"
  jq -e --arg sha "$sha" '.annotations["org.opencontainers.image.revision"] == $sha' "$scratch/index" >/dev/null
  for arch in amd64 arm64; do
    platform=$(jq -er --arg arch "$arch" \
      '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch)] | select(length == 1) | .[0].digest' "$scratch/index")
    actual_platform=$(docker buildx imagetools inspect --raw "$image@$platform" | shasum -a 256 | cut -d' ' -f1)
    test "sha256:$actual_platform" = "$platform"
    printf '%s %s linux/%s %s\n' "$image" "$actual" "$arch" "$platform"
  done
done
```

For a newly built main image, confirm the index version on the verified digest with `docker buildx imagetools inspect --raw "ghcr.io/enthouan/trello-mcp@$expected" | jq -e '.annotations["org.opencontainers.image.version"] == "latest"'`. Record the four verification lines with the run links. The historical Release rerun restrictions in [cutover history](#cutover-history-and-rollback) still apply.

## Release and verification

After the approved release PR merges, a stable annotated tag push on the upstream repository runs the existing release-policy and GHCR image jobs. After the image job verifies release identity, both platform images and attestations, native offline discovery and applicable GHCR aliases, it passes the verified source revision and index digest to the Docker Hub workflow. The official Registry job consumes the same verified image independently. Report both jobs even when their outcomes differ. Follow the [primary release procedure](mcp-registry.md#release-preparation-and-publication-order).

The `preview` job reads the exact GHCR tag and the digest-pinned source anonymously. The `publish` job copies from `ghcr.io/enthouan/trello-mcp@sha256:…` using the checksum-pinned Linux AMD64 regctl v0.11.7 and `image copy --force-recursive`. This preserves the original index bytes, both platform manifests, configurations, filesystem layers, attestation manifests and statements. The annotations and labels continue to identify the GHCR build. See the [regctl release](https://github.com/regclient/regclient/releases/tag/v0.11.7), [recursive copy options](https://regclient.org/cli/regctl/image/copy/) and [attestation layout](https://docs.docker.com/build/metadata/attestations/attestation-storage/).

Public reads verify digest and descriptor sizes throughout the graph, streaming filesystem layers. Both linux/amd64 and linux/arm64 must pass Trello's configuration and invocation checks, populated SPDX and maximum-mode BuildKit provenance checks, with statements bound to each platform digest. Separately, the smoke step anonymously pulls the image from Docker Hub by digest for the runner's platform. It initializes stdio and lists every runtime tool with synthetic Trello credentials, networking disabled and the image's own health check enabled. It reports which platform actually ran. The existing `image:verify` command retains its metadata-only scope.

The workflow treats an identical complete exact tag as a verified no-op. A different exact digest fails. A matching index with confirmed missing referenced content can be repaired from the original source. Authentication errors, ambiguous 404s, throttling and inconclusive read-back cannot authorize an overwrite. If a copy response is lost, the writer reads back the tag and graph with bounded retries before reporting the outcome.

For exact version tags, stable release and authorized recovery writers share a separate concurrency group, `dockerhub-publish-${{ github.repository }}`. It serializes writes to those tags and queues up to 100 pending jobs with `queue: max` and `cancel-in-progress: false`. The release writer rechecks the annotated tag object observed by the image job or recovery preview before writing. Coordinate external Docker Hub writers with the repository owner because they operate outside the queue. [GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

## Preview and recover a release

For a tag that uses the current exact-version-only workflow, rerun the failed Docker Hub job in its original `Release` run (`dockerhub / preview` or `dockerhub / publish`). A retry reuses the verified immutable GHCR source. For tags that predate this policy or need a fix from a newer workflow revision, follow the manual recovery procedure.

Use **dockerhub** on reviewed `main` for a read-only preview. Obtain the full source commit and index digest from the original successful image job, including its source discovery and alias results. Confirm the tag still peels to that commit. Verify the original GHCR evidence independently. For example, use the following commands after setting the three variables to the reviewed values.

```bash
corepack pnpm image:verify --version "${tag#v}" --revision "$revision" --digest "$digest"
gh workflow run dockerhub.yml --repo enthouan/trello-mcp --ref main \
  -f tag="$tag" -f revision="$revision" -f digest="$digest" -f publish=false
```

The default preview performs anonymous source graph verification and native source discovery, then inspects the destination. It reads the historical package, Registry manifest and generated runtime catalog in the selected revision's README as data. Code, schema and installed dependencies come from the reviewed workflow checkout. A missing historical catalog stops recovery. A missing or private destination requires owner setup before a successful preview.

## Emergency manual publication

A manual `publish=true` dispatch of `dockerhub.yml` repairs one exact version. The normal `dockerhub` environment leaves this operation disabled. Arrange a recovery window with the owner because the temporary reviewer rule also applies to normal publications from `main` and release tags.

1. Record the successful preview, reviewed workflow commit, release tag, original revision, verified GHCR index digest, and current exact Docker Hub digest. Obtain owner authorization for that version.
2. On the `dockerhub` environment, add **enthouan** as a required reviewer, permit self-review, and keep administrator bypass disabled. Verify these settings and the normal branch and tag rules. Enable the **environment** variable `DOCKERHUB_ALLOW_MANUAL_RECOVERY=true`.
3. Dispatch `dockerhub.yml` from the reviewed `main` commit using the same tag, revision and digest as the preview, with `-f publish=true`. The owner checks the preview and approves that specific pending writer in GitHub.
4. Remove the temporary variable after the writer finishes. Check for other queued or waiting manual writers and resolve them before removing the required reviewer. Verify the variable is absent, required reviewers are empty, administrator bypass is disabled, and the branch and tag rules match the normal policy.

Record the release tag, workflow URL, job and attempt, source and destination index and platform digests, anonymous graph checks, native discovery and health result. An authorized repeat should verify exact-tag reuse. Link the original GHCR and official Registry evidence separately.

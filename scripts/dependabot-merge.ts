import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repo = "enthouan/trello-mcp";
const root = `repos/${repo}`;
const shaPattern = /^[0-9a-f]{40}$/;
const policy = "dependabot-policy.yml";
const requiredWorkflows: Record<string, string[]> = {
  [policy]: ["policy"],
  "build-and-test.yml": ["check", "docker"],
  "live-smoke.yml": ["smoke"],
};
type Association = { number: number; base: { ref: string } };
type Run = {
  id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string } | null;
  pull_requests: Association[];
  run_number: number;
  run_attempt: number;
};
type Job = {
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
};
type Pull = {
  state: string;
  isDraft: boolean;
  author: { login: string; __typename: string } | null;
  headRepository: { nameWithOwner: string } | null;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  baseRefOid: string;
  mergeable: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  reviewThreads: { nodes: { isResolved: boolean }[] };
};
type Api = <T>(...args: string[]) => T;
const query = `query($number: Int!, $endCursor: String) {
  repository(owner: "enthouan", name: "trello-mcp") {
    pullRequest(number: $number) {
      state isDraft author { login __typename } headRepository { nameWithOwner }
      headRefName headRefOid baseRefName baseRefOid mergeable mergeStateStatus reviewDecision
      reviewThreads(first: 100, after: $endCursor) {
        nodes { isResolved }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

function matchesPr(run: Run, number: number, sha: string, branch: string) {
  return (
    run.event === "pull_request" &&
    run.head_sha === sha &&
    run.head_branch === branch &&
    run.head_repository?.full_name === repo &&
    run.pull_requests.length === 1 &&
    run.pull_requests[0]?.number === number &&
    run.pull_requests[0].base.ref === "main"
  );
}

function passingRun(
  api: Api,
  file: string,
  number: number,
  sha: string,
  branch: string,
) {
  const path = `.github/workflows/${file}`;
  const params = new URLSearchParams({
    head_sha: sha,
    event: "pull_request",
    branch,
    per_page: "100",
  });
  const pages = api<{ workflow_runs: Run[] }[]>(
    `${root}/actions/workflows/${file}/runs?${params}`,
    "--paginate",
    "--slurp",
  );
  const [latest] = pages
    .flatMap((page) => page.workflow_runs)
    .filter((run) => run.path === path && matchesPr(run, number, sha, branch))
    .sort((a, b) => b.run_number - a.run_number);
  if (latest?.status !== "completed" || latest.conclusion !== "success")
    return false;
  const jobs = api<{ jobs: Job[] }[]>(
    `${root}/actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs?per_page=100`,
    "--paginate",
    "--slurp",
  ).flatMap((page) => page.jobs);
  return requiredWorkflows[file]?.every((name) => {
    const named = jobs.filter((job) => job.name === name);
    const job = named[0];
    return (
      named.length === 1 &&
      job?.head_sha === sha &&
      job.status === "completed" &&
      job.conclusion === "success" &&
      (file !== policy ||
        job.steps.some(
          (step) =>
            step.name === "Eligible Dependabot head" &&
            step.conclusion === "success",
        ))
    );
  });
}

function readyPull(
  api: Api,
  number: number,
  sha: string,
  branch: string,
  base: string,
) {
  const pages = api<{ data: { repository: { pullRequest: Pull | null } } }[]>(
    "graphql",
    "--paginate",
    "--slurp",
    "-f",
    `query=${query}`,
    "-F",
    `number=${number}`,
  );
  return (
    pages.length > 0 &&
    pages.every(({ data }) => {
      const pr = data.repository.pullRequest;
      return (
        pr?.state === "OPEN" &&
        !pr.isDraft &&
        pr.author?.__typename === "Bot" &&
        pr.author.login === "dependabot" &&
        pr.headRepository?.nameWithOwner === repo &&
        pr.headRefName === branch &&
        pr.headRefOid === sha &&
        pr.baseRefName === "main" &&
        pr.baseRefOid === base &&
        pr.mergeable === "MERGEABLE" &&
        // Optional checks can make a mergeable PR UNSTABLE. The merge
        // endpoint still enforces configured required checks and hooks.
        ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeStateStatus) &&
        (pr.reviewDecision === null || pr.reviewDecision === "APPROVED") &&
        pr.reviewThreads.nodes.every((thread) => thread.isResolved)
      );
    })
  );
}

// The triggering completion is a wake-up, not a grant. Query GitHub for the
// latest run of each canonical workflow and the current protected PR state.
export function mergeDependabot(run: Run, api: Api): string | undefined {
  const { head_sha: sha, head_branch: branch } = run;
  const number = run.pull_requests[0]?.number;
  if (
    !number ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    !shaPattern.test(sha) ||
    run.conclusion !== "success" ||
    !matchesPr(run, number, sha, branch) ||
    !Object.keys(requiredWorkflows).some(
      (file) => run.path === `.github/workflows/${file}`,
    )
  )
    return;

  const main = api<{ protected: boolean; commit: { sha: string } }>(
    `${root}/branches/main`,
  );
  const base = main.commit.sha;
  if (
    !main.protected ||
    !shaPattern.test(base) ||
    !readyPull(api, number, sha, branch, base)
  )
    return;

  // pull_request uses the PR's workflow. Accept its policy marker only when
  // the complete policy file is identical to the one on trusted main.
  const policyBlob = (ref: string) =>
    api<{ sha: string }>(
      `${root}/contents/.github/workflows/${policy}?ref=${ref}`,
      "--jq",
      "{sha}",
    ).sha;
  const trusted = policyBlob(base);
  if (!shaPattern.test(trusted) || policyBlob(sha) !== trusted) return;
  const comparison = api<{
    status: string;
    merge_base_commit: { sha: string };
  }>(
    `${root}/compare/${base}...${sha}`,
    "--jq",
    "{status, merge_base_commit: {sha: .merge_base_commit.sha}}",
  );
  if (
    comparison.status !== "ahead" ||
    comparison.merge_base_commit.sha !== base
  )
    return;
  for (const file of Object.keys(requiredWorkflows)) {
    if (!passingRun(api, file, number, sha, branch)) return;
  }
  if (!readyPull(api, number, sha, branch, base)) return;
  // No admin override, queue bypass or deferred --auto. The endpoint checks
  // branch protections and fails if the head changed since our inspection.
  const result = api<{ merged: boolean; sha: string }>(
    `${root}/pulls/${number}/merge`,
    "--method",
    "PUT",
    "-f",
    "merge_method=squash",
    "-f",
    `sha=${sha}`,
  );
  if (!result.merged || !shaPattern.test(result.sha))
    throw new Error("GitHub did not confirm a squash merge");
  return result.sha;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (
    process.env.GITHUB_EVENT_NAME !== "workflow_run" ||
    process.env.GITHUB_REPOSITORY !== repo ||
    process.env.GITHUB_REF !== "refs/heads/main"
  )
    throw new Error("Expected the default-branch coordinator");
  const { workflow_run } = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
  );
  const sha = mergeDependabot(workflow_run, (...args) =>
    JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8" })),
  );
  if (sha)
    appendFileSync(process.env.GITHUB_OUTPUT ?? "", `squash-sha=${sha}\n`);
}

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { mergeDependabot } from "../scripts/dependabot-merge.js";

const repo = "enthouan/trello-mcp";
const head = "a".repeat(40);
const base = "b".repeat(40);
const squash = "c".repeat(40);
const blob = "d".repeat(40);
const policyFile = "dependabot-policy.yml";
const buildFile = "build-and-test.yml";
const smokeFile = "live-smoke.yml";
const files = [policyFile, buildFile, smokeFile] as const;
const expression = (value: string) => `\${{ ${value} }}`;
const readWorkflow = (file: string) =>
  parse(
    readFileSync(
      new URL(`../.github/workflows/${file}`, import.meta.url),
      "utf8",
    ),
  );

function fixtures() {
  const makeRun = (file: string, id: number) => ({
    id,
    path: `.github/workflows/${file}`,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    head_sha: head,
    head_branch: "dependabot/npm_and_yarn/test",
    head_repository: { full_name: repo },
    pull_requests: [{ number: 12, base: { ref: "main" } }],
    run_number: 3,
    run_attempt: 2,
  });
  const policyRun = makeRun(policyFile, 1);
  const buildRun = makeRun(buildFile, 2);
  const smokeRun = makeRun(smokeFile, 3);
  const runs = [policyRun, buildRun, smokeRun];
  const marker = { name: "Eligible Dependabot head", conclusion: "success" };
  const job = (name: string) => ({
    name,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    steps: name === "policy" ? [marker] : [],
  });
  const check = job("check");
  const smoke = job("smoke");
  const buildJobs = [check, job("docker")];
  const jobs = [[job("policy")], buildJobs, [smoke]];
  const pr = {
    state: "OPEN",
    isDraft: false,
    author: { __typename: "Bot", login: "dependabot" },
    headRepository: { nameWithOwner: repo },
    headRefName: policyRun.head_branch,
    headRefOid: head,
    baseRefName: "main",
    baseRefOid: base,
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    reviewDecision: null,
    reviewThreads: { nodes: [{ isResolved: true }] },
  };
  const data = {
    pr,
    runs,
    jobs,
    repeatCheck: () => {},
    protected: true,
    headPolicyBlob: blob,
    ancestor: base,
    response: { merged: true, sha: squash },
    merges: [] as string[][],
  };
  let reads = 0;
  function api(path: string, ...args: string[]): unknown {
    if (path === "graphql") {
      expect(args).toContain("number=12");
      if (++reads > 1) data.repeatCheck();
      return [{ data: { repository: { pullRequest: pr } } }];
    }
    if (path.endsWith("/branches/main"))
      return { protected: data.protected, commit: { sha: base } };
    if (path.includes("/contents/"))
      return { sha: path.endsWith(base) ? blob : data.headPolicyBlob };
    if (path.includes("/compare/"))
      return { status: "ahead", merge_base_commit: { sha: data.ancestor } };
    if (path.includes("/actions/workflows/")) {
      expect(path).toContain(`head_sha=${head}`);
      const file = files.find((f) => path.includes(`/${f}/runs?`));
      return [
        { workflow_runs: runs.filter((r) => r.path.endsWith(`/${file}`)) },
      ];
    }
    if (path.includes("/attempts/")) {
      const match = /\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?/.exec(path);
      const id = Number(match?.[1]);
      expect(Number(match?.[2])).toBe(
        runs.find((run) => run.id === id)?.run_attempt,
      );
      return [{ jobs: jobs[id - 1] }];
    }
    if (path.endsWith("/pulls/12/merge")) {
      data.merges.push(args);
      pr.state = "MERGED";
      return data.response;
    }
    throw new Error(`Unexpected route ${path}`);
  }
  return {
    ...data,
    data,
    policyRun,
    buildRun,
    smokeRun,
    check,
    smoke,
    marker,
    buildJobs,
    tryMerge: (run = policyRun) =>
      mergeDependabot(
        run,
        <T>(p: string, ...args: string[]) => api(p, ...args) as T,
      ),
  };
}

describe("protected Dependabot squash", () => {
  it.each(["policyRun", "buildRun", "smokeRun"] as const)(
    "last completion from %s merges the eligible head once",
    (last) => {
      const f = fixtures();
      f[last].status = "in_progress";
      f[last].conclusion = "";
      expect(
        f.tryMerge(last === "policyRun" ? f.smokeRun : f.policyRun),
      ).toBeUndefined();
      f[last].status = "completed";
      f[last].conclusion = "success";
      expect(f.tryMerge(f[last])).toBe(squash);
      expect(f.merges).toEqual([
        ["--method", "PUT", "-f", "merge_method=squash", "-f", `sha=${head}`],
      ]);
      expect(f.tryMerge(f[last])).toBeUndefined();
      expect(f.merges).toHaveLength(1);
    },
  );

  it.each([
    [
      "fork",
      (f) => {
        f.pr.headRepository.nameWithOwner = "fork/trello-mcp";
      },
    ],
    [
      "fork trigger",
      (f) => {
        f.policyRun.head_repository.full_name = "fork/trello-mcp";
      },
    ],
    [
      "wrong base",
      (f) => {
        f.pr.baseRefName = "release";
      },
    ],
    [
      "wrong event",
      (f) => {
        f.policyRun.event = "push";
      },
    ],
    [
      "unknown workflow",
      (f) => {
        f.policyRun.path = ".github/workflows/other.yml";
      },
    ],
    [
      "missing PR association",
      (f) => {
        f.policyRun.pull_requests = [];
      },
    ],
    [
      "absent CI",
      (f) => {
        f.runs.pop();
      },
    ],
    [
      "nonbot",
      (f) => {
        f.pr.author.login = "contributor";
      },
    ],
    [
      "draft",
      (f) => {
        f.pr.isDraft = true;
      },
    ],
    [
      "modified eligibility workflow",
      (f) => {
        f.data.headPolicyBlob = head;
      },
    ],
    [
      "unprotected main",
      (f) => {
        f.data.protected = false;
      },
    ],
    [
      "stale base",
      (f) => {
        f.data.ancestor = head;
      },
    ],
    [
      "blocked by protections",
      (f) => {
        f.pr.mergeStateStatus = "BLOCKED";
      },
    ],
    [
      "unresolved review",
      (f) => {
        f.pr.reviewThreads.nodes = [{ isResolved: false }];
      },
    ],
    [
      "failed aggregate CI",
      (f) => {
        f.buildRun.conclusion = "failure";
      },
    ],
    [
      "missing docker",
      (f) => {
        f.buildJobs.pop();
      },
    ],
    [
      "skipped check",
      (f) => {
        f.check.conclusion = "skipped";
      },
    ],
    [
      "failed smoke",
      (f) => {
        f.smoke.conclusion = "failure";
      },
    ],
    [
      "stale CI job",
      (f) => {
        f.smoke.head_sha = base;
      },
    ],
    [
      "ineligible metadata",
      (f) => {
        f.marker.conclusion = "skipped";
      },
    ],
    [
      "policy from a different PR",
      (f) => {
        f.policyRun.pull_requests = [{ number: 99, base: { ref: "main" } }];
      },
    ],
    [
      "outdated head",
      (f) => {
        f.pr.headRefOid = base;
      },
    ],
    [
      "head changes before merge",
      (f) => {
        f.data.repeatCheck = () => {
          f.pr.headRefOid = base;
        };
      },
    ],
    [
      "base changes before merge",
      (f) => {
        f.data.repeatCheck = () => {
          f.pr.baseRefOid = head;
        };
      },
    ],
    [
      "late successful CI with newer pending run",
      (f) => {
        f.runs.push({
          ...f.buildRun,
          id: 4,
          run_number: 4,
          status: "in_progress",
          conclusion: "",
        });
      },
    ],
  ] satisfies [string, (f: ReturnType<typeof fixtures>) => void][])(
    "skips %s",
    (_label, mutate) => {
      const f = fixtures();
      mutate(f);
      expect(f.tryMerge(f.buildRun)).toBeUndefined();
      expect(f.merges).toHaveLength(0);
    },
  );

  it.each(["check", "docker"])(
    "waits for a full Build and Test retry when the latest attempt omits %s",
    (missing) => {
      const f = fixtures();
      const full = [...f.buildJobs];
      f.jobs[1] = full.filter((job) => job.name !== missing);
      expect(f.tryMerge(f.buildRun)).toBeUndefined();
      expect(f.merges).toHaveLength(0);

      f.buildRun.run_attempt += 1;
      f.jobs[1] = full;
      expect(f.tryMerge(f.buildRun)).toBe(squash);
      expect(f.merges).toHaveLength(1);
    },
  );

  it.each(["UNSTABLE", "HAS_HOOKS"])(
    "lets GitHub enforce its remaining gates for a mergeable %s PR",
    (state) => {
      const f = fixtures();
      f.pr.mergeStateStatus = state;
      expect(f.tryMerge()).toBe(squash);
    },
  );

  it.each([
    { merged: false, sha: squash },
    { merged: true, sha: "main" },
  ])("emits no revision from an unconfirmed merge", (response) => {
    const f = fixtures();
    f.data.response = response;
    expect(() => f.tryMerge()).toThrow("did not confirm");
  });
});

describe("Dependabot workflow boundaries", () => {
  const policy = readWorkflow(policyFile);
  const merge = readWorkflow("dependabot-auto-merge.yml");
  const steps = policy.jobs.policy.steps;
  it("uses real read-only PR metadata and a privileged coordinator on the default branch", () => {
    expect(Object.keys(policy.on)).toEqual(["pull_request"]);
    expect(policy.permissions).toEqual({
      contents: "read",
      "pull-requests": "read",
    });
    expect(
      steps
        .filter((s: { uses?: string }) => s.uses)
        .map((s: { uses: string }) => s.uses),
    ).toEqual([
      expect.stringMatching(/^dependabot\/fetch-metadata@[0-9a-f]{40}$/u),
    ]);
    expect(steps[0].with).toEqual({
      "github-token": expression("github.token"),
    });
    expect(policy.jobs.policy.if).toContain(
      "github.actor == 'dependabot[bot]'",
    );
    expect(steps[1].if).toBe(
      "steps.metadata.outputs.update-type == 'version-update:semver-patch' || steps.metadata.outputs.update-type == 'version-update:semver-minor'",
    );
    expect(steps[2].if).toBe("steps.classify.outputs.eligible == 'true'");
    expect(merge.on.workflow_run).toEqual({
      workflows: ["Dependabot Policy", "Build and Test", "Live Trello Smoke"],
      types: ["completed"],
      branches: ["dependabot/**"],
    });
    expect(merge.jobs.merge.steps[0].with).toEqual({
      ref: expression("github.sha"),
      "persist-credentials": false,
    });
    expect(merge.jobs.merge.permissions).toEqual({
      actions: "read",
      contents: "write",
      "pull-requests": "read",
    });
    expect(merge.jobs.dispatch.permissions).toEqual({ actions: "write" });
    expect(merge.jobs.dispatch.needs).toBe("merge");
    expect(merge.jobs.dispatch.if).toBe("needs.merge.outputs.squash-sha != ''");
    expect(merge.jobs.dispatch.steps[0].env.TARGET_SHA).toBe(
      expression("needs.merge.outputs.squash-sha"),
    );
  });

  it("classifies only verified, exact single-commit updates whose grouped changes are all patch/minor", () => {
    const dir = mkdtempSync(join(tmpdir(), "trello-dependabot-policy-"));
    try {
      writeFileSync(join(dir, "gh"), '#!/bin/sh\nprintf "%s" "$COMMITS"\n', {
        mode: 0o700,
      });
      const commit = {
        sha: head,
        author: { login: "dependabot[bot]" },
        commit: { verification: { verified: true } },
      };
      const classify = (types: string[], commits: unknown[]) => {
        const file = join(dir, "outputs");
        writeFileSync(file, "");
        execFileSync("bash", ["-c", steps[1].run], {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_OUTPUT: file,
            GITHUB_REPOSITORY: repo,
            PR_NUMBER: "12",
            HEAD_SHA: head,
            COMMITS: JSON.stringify(commits),
            DEPENDENCIES: JSON.stringify(types.map((t) => ({ updateType: t }))),
          },
        });
        return readFileSync(file, "utf8").trim();
      };
      const patch = "version-update:semver-patch";
      expect(classify([patch, "version-update:semver-minor"], [commit])).toBe(
        "eligible=true",
      );
      for (const types of [
        [],
        ["version-update:semver-major"],
        [patch, "unknown"],
      ])
        expect(classify(types, [commit])).toBe("");
      for (const commits of [
        [{ ...commit, sha: base }],
        [commit, commit],
        [{ ...commit, author: { login: "person" } }],
        [{ ...commit, commit: { verification: { verified: false } } }],
      ])
        expect(classify([patch], commits)).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dispatches the confirmed squash on main and surfaces a failed dispatch for a job-only retry", () => {
    const dir = mkdtempSync(join(tmpdir(), "trello-dependabot-dispatch-"));
    try {
      writeFileSync(
        join(dir, "gh"),
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$LOG"\nexit "$STATUS"\n',
        { mode: 0o700 },
      );
      const log = join(dir, "args");
      const dispatch = (status: string, sha = squash) =>
        execFileSync("bash", ["-c", merge.jobs.dispatch.steps[0].run], {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_REPOSITORY: repo,
            TARGET_SHA: sha,
            LOG: log,
            STATUS: status,
          },
        });
      expect(() => dispatch("1")).toThrow();
      dispatch("0");
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        "workflow",
        "run",
        "release.yml",
        "--repo",
        repo,
        "--ref",
        "main",
        "-f",
        "push=true",
        "-f",
        `target_sha=${squash}`,
      ]);
      expect(() => dispatch("0", "main")).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

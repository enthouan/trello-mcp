import { describe, expect, it, vi } from "vitest";
import type { copyImage } from "../scripts/dockerhub.js";
import { publishMainLatest } from "../scripts/dockerhub-main.js";
import {
  MissingContent,
  type PublicRegistry,
} from "../scripts/lib/dockerhub-registry.js";

const revision = "a".repeat(40);
const digest = `sha256:${"b".repeat(64)}`;
const other = `sha256:${"c".repeat(64)}`;
const main = "refs/heads/main";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "enthouan/trello-mcp",
  GITHUB_REF: main,
  GITHUB_REF_PROTECTED: "true",
  GITHUB_EVENT_NAME: "push",
  GITHUB_WORKFLOW_REF: `enthouan/trello-mcp/.github/workflows/release.yml@${main}`,
  GITHUB_SHA: revision,
  RELEASE_COMMIT: revision,
  RELEASE_IMAGE_DIGEST: digest,
};

function setup(previous: string | null = other) {
  const git = vi.fn((args: string[]) =>
    args[0] === "rev-parse" ? revision : "",
  );
  const registry = (tag: string | null) => ({
    tagDigest: vi.fn<PublicRegistry["tagDigest"]>().mockResolvedValue(tag),
    verify: vi
      .fn<PublicRegistry["verify"]>()
      .mockResolvedValue({ digest, platforms: [] }),
  });
  const source = registry(digest),
    hub = registry(previous);
  const copy = vi.fn<typeof copyImage>(async (_digest, _tag, _env, guard) => {
    await guard();
    hub.tagDigest.mockResolvedValue(digest);
    return true;
  });
  return {
    git,
    source,
    hub,
    copy,
    confirmPublic: vi.fn(async () => {}),
    sleep: vi.fn(async () => {}),
  };
}

describe("publish main latest to Docker Hub", () => {
  it.each(["push", "workflow_dispatch"])(
    "copies the promoted immutable digest on %s then verifies it publicly",
    async (event) => {
      const deps = setup();
      const run = {
        ...env,
        GITHUB_EVENT_NAME: event,
        RELEASE_DISPATCH_INPUTS: JSON.stringify({ push: "true" }),
      };
      await expect(publishMainLatest(run, deps)).resolves.toContain(digest);
      expect(deps.copy).toHaveBeenCalledWith(
        digest,
        "latest",
        run,
        expect.any(Function),
      );
      const image = { digest, version: "latest", revision };
      expect(deps.source.verify).toHaveBeenCalledWith(image);
      expect(deps.hub.verify).toHaveBeenCalledWith(image);
      expect(deps.git).toHaveBeenCalledWith([
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "https://github.com/enthouan/trello-mcp.git",
        `+${main}:refs/remotes/origin/main`,
      ]);
      expect(deps.git).toHaveBeenCalledWith([
        "merge-base",
        "--is-ancestor",
        revision,
        "refs/remotes/origin/main",
      ]);
    },
  );
  it.each(["false", undefined])(
    "rejects push and targeted dispatch before accessing registries when GitHub reports ref protection %s",
    async (protection) => {
      for (const event of ["push", "workflow_dispatch"]) {
        const deps = setup();
        await expect(
          publishMainLatest(
            {
              ...env,
              GITHUB_REF_PROTECTED: protection,
              GITHUB_EVENT_NAME: event,
              RELEASE_DISPATCH_INPUTS: JSON.stringify({
                push: "true",
                target_sha: revision,
              }),
            },
            deps,
          ),
        ).rejects.toThrow("protected main");
        expect(deps.git).not.toHaveBeenCalled();
        expect(deps.source.tagDigest).not.toHaveBeenCalled();
        expect(deps.hub.tagDigest).not.toHaveBeenCalled();
        expect(deps.copy).not.toHaveBeenCalled();
      }
    },
  );
  it("finishes a copy-only retry for the dispatched SHA after main advances", async () => {
    const target = "d".repeat(40);
    const run = {
      ...env,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      RELEASE_DISPATCH_INPUTS: JSON.stringify({
        push: "true",
        target_sha: target,
      }),
      RELEASE_COMMIT: target,
    };
    const deps = setup();
    const identity = { version: "latest", revision: target, digest };
    deps.copy.mockRejectedValueOnce(new Error("Hub unavailable"));
    await expect(publishMainLatest(run, deps)).rejects.toThrow(
      "Hub unavailable",
    );
    await expect(publishMainLatest(run, deps)).resolves.toContain(
      "copied and verified",
    );
    await expect(publishMainLatest(run, deps)).resolves.toContain(
      "already verified",
    );

    expect(deps.git).toHaveBeenCalledWith(["rev-parse", "HEAD"]);
    expect(deps.git).toHaveBeenCalledWith([
      "merge-base",
      "--is-ancestor",
      target,
      "refs/remotes/origin/main",
    ]);
    expect(deps.copy).toHaveBeenCalledTimes(2);
    expect(deps.source.verify).toHaveBeenCalledWith(identity);
    expect(deps.hub.verify).toHaveBeenCalledWith(identity);

    deps.source.tagDigest.mockResolvedValue(other);
    await expect(publishMainLatest(run, deps)).resolves.toContain(
      "another build",
    );
    expect(deps.copy).toHaveBeenCalledTimes(2);
  });
  it.each([
    { GITHUB_ACTIONS: "false" },
    { GITHUB_REPOSITORY: "other/trello-mcp" },
    { GITHUB_REF: "refs/tags/v1.0.5" },
    { GITHUB_EVENT_NAME: "pull_request_target" },
    {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      RELEASE_DISPATCH_INPUTS: JSON.stringify({ push: "false" }),
    },
    // An eligible caller can only copy the image it explicitly selected.
    {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      RELEASE_DISPATCH_INPUTS: JSON.stringify({
        push: "true",
        target_sha: "e".repeat(40),
      }),
    },
    // Even a valid targeted dispatch must run code from the caller checkout.
    {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: "e".repeat(40),
      RELEASE_DISPATCH_INPUTS: JSON.stringify({
        push: "true",
        target_sha: revision,
      }),
    },
    {
      GITHUB_WORKFLOW_REF: `enthouan/trello-mcp/.github/workflows/dockerhub.yml@${main}`,
    },
    { RELEASE_COMMIT: "d".repeat(40) },
    { RELEASE_IMAGE_DIGEST: "latest" },
  ])("rejects an untrusted publication context %o", async (fields) => {
    const deps = setup();
    await expect(
      publishMainLatest({ ...env, ...fields }, deps),
    ).rejects.toThrow();
    expect(deps.source.tagDigest).not.toHaveBeenCalled();
    expect(deps.copy).not.toHaveBeenCalled();
  });
  it("syncs the GHCR-promoted commit even after a later merge that has not published", async () => {
    const deps = setup();
    const newTip = "d".repeat(40);
    const history = [revision, newTip];
    deps.git.mockImplementation((args) => {
      if (args[0] === "rev-parse" && args[1] === "HEAD") return revision;
      if (args[0] === "fetch") return "";
      if (
        args[0] === "merge-base" &&
        args[1] === "--is-ancestor" &&
        args[2] &&
        history.includes(args[2])
      )
        return "";
      throw new Error("revision is not on main");
    });
    await expect(publishMainLatest(env, deps)).resolves.toContain(
      "copied and verified",
    );
    // Both ancestry and the expected GHCR digest were reconfirmed immediately before the write.
    expect(
      deps.git.mock.calls.filter(([args]) => args[0] === "merge-base"),
    ).toHaveLength(2);
    expect(deps.source.tagDigest).toHaveBeenCalledTimes(3);
  });
  it("fails closed when the promoted commit is no longer on protected main", async () => {
    const deps = setup();
    deps.git.mockImplementation((args) => {
      if (args[0] === "merge-base") throw new Error("revision is not on main");
      return args[0] === "rev-parse" ? revision : "";
    });
    await expect(publishMainLatest(env, deps)).rejects.toThrow(
      "revision is not on main",
    );
    expect(deps.copy).not.toHaveBeenCalled();
  });
  it("skips a superseded digest without treating the replacement as the old revision", async () => {
    const rebuilt = setup();
    rebuilt.source.tagDigest.mockResolvedValue(other);
    await expect(publishMainLatest(env, rebuilt)).resolves.toContain(
      "another build",
    );
    expect(rebuilt.source.verify).not.toHaveBeenCalled();
    expect(rebuilt.copy).not.toHaveBeenCalled();
  });
  it("fails if GHCR latest is missing", async () => {
    const missing = setup();
    missing.source.tagDigest.mockResolvedValue(null);
    await expect(publishMainLatest(env, missing)).rejects.toThrow(
      "GHCR latest is missing",
    );
    expect(missing.copy).not.toHaveBeenCalled();
  });
  it("reuses a matching complete graph and repairs a matching incomplete graph", async () => {
    const deps = setup(digest);
    await expect(publishMainLatest(env, deps)).resolves.toContain(
      "already verified",
    );
    expect(deps.copy).not.toHaveBeenCalled();
    deps.hub.verify.mockRejectedValueOnce(new MissingContent("missing layer"));
    await expect(publishMainLatest(env, deps)).resolves.toContain(
      "copied and verified",
    );
    expect(deps.copy).toHaveBeenCalledOnce();
  });
  it("rechecks both registries after verification and before writing", async () => {
    const advanced = setup();
    advanced.source.tagDigest
      .mockResolvedValueOnce(digest)
      .mockResolvedValueOnce(other);
    await expect(publishMainLatest(env, advanced)).resolves.toContain(
      "another build",
    );
    expect(advanced.hub.verify).not.toHaveBeenCalled();
    const changed = setup(null);
    changed.hub.tagDigest.mockResolvedValueOnce(null).mockResolvedValue(other);
    await expect(publishMainLatest(env, changed)).rejects.toThrow(
      "changed before copy",
    );
    expect(changed.hub.verify).not.toHaveBeenCalled();
  });
  it.each([digest, other])(
    "fails if GHCR latest changes during the final public read-back with previous digest %s",
    async (previous) => {
      const deps = setup(previous);
      deps.hub.verify.mockImplementationOnce(async () => {
        deps.source.tagDigest.mockResolvedValue(other);
        return { digest, platforms: [] };
      });
      await expect(publishMainLatest(env, deps)).rejects.toThrow(
        "GHCR latest changed during Docker Hub verification",
      );
      expect(deps.copy).toHaveBeenCalledTimes(previous === digest ? 0 : 1);
    },
  );
  it("confirms the destination after an uncertain copy response without a second write", async () => {
    const deps = setup();
    deps.copy.mockImplementationOnce(async (_digest, _tag, _env, guard) => {
      await guard();
      deps.hub.tagDigest.mockResolvedValueOnce(other).mockResolvedValue(digest);
      return false;
    });
    await expect(publishMainLatest(env, deps)).resolves.toContain(
      "verified after an uncertain copy response",
    );
    expect(deps.copy).toHaveBeenCalledOnce();
    expect(deps.hub.verify).toHaveBeenCalledOnce();
  });
});

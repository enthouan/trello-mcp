import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { copyImage, git, report } from "./dockerhub.js";
import { confirmPublishedTag } from "./lib/dockerhub-policy.js";
import {
  MissingContent,
  PublicRegistry,
  requirePublicHub,
} from "./lib/dockerhub-registry.js";
import { imageVerificationInput, repository } from "./lib/mcp-registry.js";

const mainRef = "refs/heads/main";
type Registry = Pick<PublicRegistry, "tagDigest" | "verify">;
type Dependencies = {
  git: typeof git;
  source: Registry;
  hub: Registry;
  confirmPublic: typeof requirePublicHub;
  copy: typeof copyImage;
  sleep?: (milliseconds: number) => Promise<void>;
};

class Superseded extends Error {}

export async function publishMainLatest(
  env: NodeJS.ProcessEnv,
  deps: Dependencies,
): Promise<string> {
  const revision = imageVerificationInput.shape.revision.parse(
    env.RELEASE_COMMIT,
  );
  const digest = imageVerificationInput.shape.digest.parse(
    env.RELEASE_IMAGE_DIGEST,
  );
  // Run trusted publisher code at the caller's revision. The image can belong
  // to an earlier main commit when another merge precedes an explicit dispatch.
  const dispatch =
    env.GITHUB_EVENT_NAME === "workflow_dispatch"
      ? z
          .object({
            push: z.literal("true"),
            target_sha: z.string().optional(),
          })
          .parse(JSON.parse(env.RELEASE_DISPATCH_INPUTS ?? "null"))
      : undefined;
  const target = dispatch?.target_sha || env.GITHUB_SHA;
  assert(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_REF === mainRef &&
      env.GITHUB_REF_PROTECTED === "true" &&
      (env.GITHUB_EVENT_NAME === "push" || dispatch !== undefined) &&
      env.GITHUB_WORKFLOW_REF ===
        `${repository}/.github/workflows/release.yml@${mainRef}` &&
      target === revision &&
      deps.git(["rev-parse", "HEAD"]) === env.GITHUB_SHA,
    "Expected the upstream Release checkout on protected main and its published revision",
  );
  const identity = { version: "latest", revision, digest };
  const assertCurrent = async () => {
    const promoted = await deps.source.tagDigest("latest");
    assert(promoted, "GHCR latest is missing");
    if (promoted !== digest)
      throw new Superseded("GHCR promoted another build");
    // Main can advance before its next image builds successfully. Until GHCR
    // promotes that build, its previous verified digest still owns latest.
    const trackingRef = "refs/remotes/origin/main";
    deps.git([
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      `https://github.com/${repository}.git`,
      `+${mainRef}:${trackingRef}`,
    ]);
    deps.git(["merge-base", "--is-ancestor", revision, trackingRef]);
  };
  const verifyDestination = async () => {
    await deps.hub.verify(identity);
    assert(
      (await deps.source.tagDigest("latest")) === digest,
      "GHCR latest changed during Docker Hub verification",
    );
  };
  try {
    await assertCurrent();
    await deps.source.verify(identity);
    await deps.confirmPublic();
    const previous = await deps.hub.tagDigest("latest");
    if (previous === digest) {
      try {
        await verifyDestination();
        assert(
          (await deps.hub.tagDigest("latest")) === digest,
          "Docker Hub latest changed during verification",
        );
        return `Docker Hub latest already verified at ${digest}.`;
      } catch (error) {
        if (!(error instanceof MissingContent)) throw error;
      }
    }
    // This job shares the GHCR image job's lock, including this copy and read-back.
    const acknowledged = await deps.copy(digest, "latest", env, async () => {
      await assertCurrent();
      assert(
        (await deps.hub.tagDigest("latest")) === previous,
        "Docker Hub latest changed before copy",
      );
    });
    return await confirmPublishedTag("latest", digest, previous, acknowledged, {
      tagDigest: (tag) => deps.hub.tagDigest(tag),
      verify: verifyDestination,
      ...(deps.sleep && { sleep: deps.sleep }),
    });
  } catch (error) {
    if (!(error instanceof Superseded)) throw error;
    return `Skipped Docker Hub latest for ${revision}: ${error.message}.`;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    report(
      await publishMainLatest(process.env, {
        git,
        source: new PublicRegistry("ghcr.io"),
        hub: new PublicRegistry("docker.io"),
        confirmPublic: requirePublicHub,
        copy: copyImage,
      }),
    );
  } catch (error) {
    console.error(
      "Docker Hub main publication failed.",
      error instanceof Error ? error.message : "Unknown error",
    );
    process.exitCode = 1;
  }
}

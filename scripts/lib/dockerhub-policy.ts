import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import {
  MissingContent,
  type ReleaseImageIdentity,
} from "./dockerhub-registry.js";
import {
  imageVerificationInput,
  repository,
  stableRelease,
  validateManifest,
} from "./mcp-registry.js";
import { releaseToolNames } from "./release-discovery.js";

type Git = (args: string[]) => string;
type Schema = Record<string, unknown>;
const main = "refs/remotes/origin/main";

function releaseFiles(revision: string, run: Git) {
  return {
    pkg: run(["show", `${revision}:package.json`]),
    manifest: run(["show", `${revision}:server.json`]),
  };
}

function releaseManifest(
  version: string,
  { pkg, manifest }: ReturnType<typeof releaseFiles>,
  schema: Schema,
) {
  return validateManifest(
    JSON.parse(manifest),
    z
      .object({ name: z.literal("trello-mcp"), version: z.string() })
      .parse(JSON.parse(pkg)).version,
    schema,
    version,
  );
}

export function selectedRelease(
  env: NodeJS.ProcessEnv,
  run: Git,
  schema: Schema,
  mode: "preview" | "discover" | "exact" = "preview",
) {
  const ref = env.GITHUB_REF;
  const tag = env.RELEASE_TAG;
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== repository ||
    !tag?.startsWith("v")
  )
    throw new Error("Expected an upstream stable release.");
  const identity = imageVerificationInput.parse({
    version: tag.slice(1),
    revision: env.RELEASE_COMMIT,
    digest: env.RELEASE_IMAGE_DIGEST,
  });
  const tagRef = `refs/tags/${tag}`;
  if (env.GITHUB_EVENT_NAME === "push") {
    const version = stableRelease({
      eventName: "push",
      repository: env.GITHUB_REPOSITORY,
      ref,
    });
    if (
      version !== identity.version ||
      env.GITHUB_SHA !== identity.revision ||
      env.GITHUB_WORKFLOW_REF !==
        `${repository}/.github/workflows/release.yml@${tagRef}`
    )
      throw new Error(
        "The verified image outputs must belong to this canonical stable tag push.",
      );
  } else if (
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    ref !== "refs/heads/main" ||
    env.GITHUB_WORKFLOW_REF !==
      `${repository}/.github/workflows/dockerhub.yml@${ref}`
  ) {
    throw new Error(
      "Docker Hub recovery must run the reviewed workflow from main.",
    );
  }
  if (
    run(["rev-parse", "HEAD"]) !== env.GITHUB_SHA ||
    run(["cat-file", "-t", tagRef]) !== "tag" ||
    run(["rev-parse", `${tagRef}^{commit}`]) !== identity.revision
  )
    throw new Error("Checkout, event, and annotated release tag disagree.");
  const tagObject = imageVerificationInput.shape.revision.parse(
    run(["rev-parse", tagRef]),
  );
  const firstRecoveryRead =
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    mode === "preview" &&
    !env.EXPECTED_TAG_OBJECT;
  if (!firstRecoveryRead && env.EXPECTED_TAG_OBJECT !== tagObject)
    throw new Error(
      "Selected annotated tag object changed or is missing from the verified job outputs.",
    );
  run(["merge-base", "--is-ancestor", "HEAD", main]);
  run(["merge-base", "--is-ancestor", identity.revision, main]);
  const manifest = releaseManifest(
    identity.version,
    releaseFiles(identity.revision, run),
    schema,
  );
  const tools = releaseToolNames(
    run(["show", `${identity.revision}:README.md`]),
  );
  return { ...identity, manifest, tools, tagObject };
}

// Fetch the selected tag into a separate ref so a remote retag cannot change
// the annotated object recorded by the image job or recovery preview.
export function verifyRemoteRelease(
  selected: ReleaseImageIdentity & { tagObject: string },
  run: Git,
) {
  const remoteTag = "refs/dockerhub/selected-tag";
  run([
    "fetch",
    "--atomic",
    "--no-tags",
    "--no-recurse-submodules",
    `https://github.com/${repository}.git`,
    `+refs/heads/main:${main}`,
    `+refs/tags/v${selected.version}:${remoteTag}`,
  ]);
  if (run(["rev-parse", remoteTag]) !== selected.tagObject)
    throw new Error("Selected remote annotated tag changed.");
  run(["merge-base", "--is-ancestor", "HEAD", main]);
  run(["merge-base", "--is-ancestor", selected.revision, main]);
}

type Dependencies = {
  verifyRelease: () => void;
  tagDigest: (tag: string) => Promise<string | null>;
  verify: () => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
};

type Plan = {
  action: "copy" | "repair" | "verified";
  previous: string | null;
  detail: string;
};

export async function planExactTag(
  selected: ReleaseImageIdentity,
  deps: Dependencies,
): Promise<Plan> {
  imageVerificationInput.shape.version.parse(selected.version);
  deps.verifyRelease();
  const previous = await deps.tagDigest(selected.version);
  if (previous === null)
    return { action: "copy", previous, detail: "tag is absent" };
  if (previous !== selected.digest)
    throw new Error(
      `Immutable conflict at exact Docker Hub tag ${selected.version}.`,
    );
  try {
    await deps.verify();
    return { action: "verified", previous, detail: "complete graph verified" };
  } catch (error) {
    if (!(error instanceof MissingContent)) throw error;
    return { action: "repair", previous, detail: error.message };
  }
}

export async function publishExactTag(
  selected: ReleaseImageIdentity,
  deps: Dependencies,
  copy: (tag: string, beforeWrite: () => Promise<void>) => Promise<boolean>,
): Promise<string> {
  const tag = selected.version;
  const plan = await planExactTag(selected, deps);
  if (plan.action === "verified") {
    if ((await deps.tagDigest(tag)) !== plan.previous)
      throw new Error(`${tag} changed during verification.`);
    return `${tag} verified at ${selected.digest}; complete existing image reused.`;
  }
  // The copier calls this after publisher login, immediately before regctl writes.
  const acknowledged = await copy(tag, async () => {
    deps.verifyRelease();
    if ((await deps.tagDigest(tag)) !== plan.previous)
      throw new Error(
        "Destination changed before write. Inspect the Docker Hub tag and retry.",
      );
  });
  return confirmPublishedTag(
    tag,
    selected.digest,
    plan.previous,
    acknowledged,
    deps,
  );
}

export async function confirmPublishedTag(
  tag: string,
  digest: string,
  previous: string | null,
  acknowledged: boolean,
  deps: Pick<Dependencies, "tagDigest" | "verify" | "sleep">,
) {
  // A lost copy response can follow a committed tag. Only repeat public reads.
  for (let attempt = 0; attempt < 5; attempt++) {
    const observed = await deps.tagDigest(tag);
    if (observed === digest) {
      try {
        await deps.verify();
        if ((await deps.tagDigest(tag)) !== digest)
          throw new Error(`${tag} changed during verification.`);
        return `${tag} ${acknowledged ? "copied and verified" : "verified after an uncertain copy response"} at ${digest}.`;
      } catch (error) {
        if (!(error instanceof MissingContent)) throw error;
      }
    } else if (observed !== null && observed !== previous) {
      throw new Error(`Conflicting Docker Hub read-back for ${tag}.`);
    }
    if (attempt < 4) await (deps.sleep ?? setTimeout)(1000 * 2 ** attempt);
  }
  throw new Error(
    `Copy of ${tag} remains unconfirmed. Inspect the Docker Hub tag before retrying publication.`,
  );
}

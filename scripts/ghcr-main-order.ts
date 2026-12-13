import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { MissingContent, PublicRegistry } from "./lib/dockerhub-registry.js";
import {
  imageName,
  imageVerificationInput,
  repository,
} from "./lib/mcp-registry.js";

const runNumber = z.string().regex(/^[1-9]\d*$/);
const revisionKey = "org.opencontainers.image.revision";
const runKey = "io.github.actions.run.number";
const indexType = "application/vnd.oci.image.index.v1+json";
const index = z.object({
  schemaVersion: z.literal(2),
  mediaType: z.literal(indexType),
  manifests: z
    .array(z.object({ digest: imageVerificationInput.shape.digest }))
    .nonempty(),
  annotations: z.record(z.string(), z.string()),
});
const missing = z.object({
  errors: z.array(z.object({ code: z.literal("MANIFEST_UNKNOWN") })).nonempty(),
});

async function indexReader(env: NodeJS.ProcessEnv, fetcher: typeof fetch) {
  const repo = z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .parse(env.GITHUB_REPOSITORY);
  assert(
    env.GITHUB_ACTOR && env.GHCR_READ_TOKEN,
    "GHCR pull credentials are missing",
  );
  const credentials = Buffer.from(
    `${env.GITHUB_ACTOR}:${env.GHCR_READ_TOKEN}`,
  ).toString("base64");
  const base = `https://ghcr.io/v2/${repo.toLowerCase()}/manifests/`;
  const auth = await fetcher(
    `https://ghcr.io/token?service=ghcr.io&scope=repository:${repo.toLowerCase()}:pull`,
    {
      headers: { Authorization: `Basic ${credentials}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  assert(auth.ok, `GHCR authorization failed (HTTP ${auth.status})`);
  const { token } = z
    .object({ token: z.string().min(1) })
    .parse(await auth.json());
  return async (ref: string) => {
    const response = await fetcher(base + ref, {
      headers: { Authorization: `Bearer ${token}`, Accept: indexType },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (
      !ref.startsWith("sha256:") &&
      response.status === 404 &&
      missing.safeParse(await response.json()).success
    )
      return null;
    assert(response.ok, `GHCR index read failed (HTTP ${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    assert.equal(
      hash,
      response.headers.get("docker-content-digest"),
      "GHCR index digest mismatch",
    );
    if (ref.startsWith("sha256:"))
      assert.equal(hash, ref, "Unexpected candidate digest");
    const { annotations } = index.parse(JSON.parse(bytes.toString("utf8")));
    assert.equal(
      annotations["org.opencontainers.image.source"],
      `https://github.com/${repo}`,
      "Unexpected image source",
    );
    return {
      digest: hash,
      version: annotations["org.opencontainers.image.version"],
      revision: imageVerificationInput.shape.revision.parse(
        annotations[revisionKey],
      ),
      number: runNumber.optional().parse(annotations[runKey]),
    };
  };
}

// Probe only inside the same writer lock used for the build and promotion.
// A missing tag can authorize a build. A missing object inside a tag's graph cannot.
export async function prepareMainImage(
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
  registry: Pick<PublicRegistry, "verify"> = new PublicRegistry("ghcr.io"),
): Promise<{ digest: string } | { buildTag: string }> {
  assert.equal(env.GITHUB_REPOSITORY, repository);
  const revision = imageVerificationInput.shape.revision.parse(
    env.BUILD_REVISION,
  );
  const read = await indexReader(env, fetcher);
  const latest = await read("latest");
  const verify = async (digest: string, version = "latest") => {
    await registry.verify({ version, revision, digest });
    return { digest };
  };
  if (latest?.revision === revision) return verify(latest.digest);

  let tag = `sha-${revision}`;
  let candidate = await read(tag);
  if (candidate) {
    assert.equal(
      candidate.revision,
      revision,
      "Commit alias has another revision",
    );
    const stable = imageVerificationInput.shape.version.safeParse(
      candidate.version,
    );
    if (stable.success) {
      // The stable publisher repairs the shared sha-* tag. Keep that verified
      // release accessible and use a separate tag for this commit's main build.
      const exact = await read(stable.data);
      assert.equal(
        exact?.digest,
        candidate.digest,
        "Conflicting exact release tag",
      );
      await verify(candidate.digest, stable.data);
      tag = `main-sha-${revision}`;
      candidate = await read(tag);
    }
  }
  if (!candidate) return { buildTag: `${imageName}:${tag}` };
  assert.equal(candidate.revision, revision, "Main image has another revision");
  return verify(candidate.digest);
}

// Run numbers order different builds of the same commit. A reused build
// keeps its original run number even when a later dispatch selects it.
export async function mainBuildOrder(
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
  checkAncestor = (previous: string, candidate: string) => {
    execFileSync("git", ["merge-base", "--is-ancestor", previous, candidate], {
      stdio: "ignore",
    });
  },
): Promise<"promote" | "superseded" | "current"> {
  const revision = imageVerificationInput.shape.revision.parse(
    env.BUILD_REVISION,
  );
  const digest = imageVerificationInput.shape.digest.parse(env.IMAGE_DIGEST);
  const number = runNumber.parse(env.GITHUB_RUN_NUMBER);
  const read = await indexReader(env, fetcher);
  const candidate = await read(digest);
  assert(
    candidate?.revision === revision &&
      (env.REUSED_DIGEST === digest || candidate.number === number),
    "Candidate index does not identify this commit and workflow run number",
  );
  const previous = await read("latest");
  if (!previous) return "promote";
  if (
    previous.revision === revision &&
    previous.number &&
    BigInt(previous.number) > BigInt(number)
  )
    return "superseded";
  if (previous.digest === digest) return "current";
  if (previous.revision !== revision) {
    checkAncestor(previous.revision, revision);
    return "promote";
  }
  assert(
    previous.number && candidate.number,
    "Cannot order different builds of this commit without both run numbers",
  );
  return BigInt(previous.number) > BigInt(candidate.number)
    ? "superseded"
    : "promote";
}

export async function dockerHubStatus(
  env: NodeJS.ProcessEnv,
  hub: Pick<PublicRegistry, "tagDigest" | "verify"> = new PublicRegistry(
    "docker.io",
  ),
): Promise<"complete" | "needs-copy"> {
  assert.equal(env.GITHUB_REPOSITORY, repository);
  const revision = imageVerificationInput.shape.revision.parse(
    env.BUILD_REVISION,
  );
  const digest = imageVerificationInput.shape.digest.parse(env.IMAGE_DIGEST);
  if ((await hub.tagDigest("latest")) !== digest) return "needs-copy";
  try {
    await hub.verify({ version: "latest", revision, digest });
  } catch (error) {
    if (error instanceof MissingContent) return "needs-copy";
    throw error;
  }
  // The public tag can change while the immutable graph is being verified.
  return (await hub.tagDigest("latest")) === digest ? "complete" : "needs-copy";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    if (process.argv[2] === "prepare") {
      const output = process.env.GITHUB_OUTPUT;
      assert(output, "Missing Actions output file");
      const result = await prepareMainImage(process.env);
      await appendFile(
        output,
        "digest" in result
          ? `digest=${result.digest}\n`
          : `build-tag=${result.buildTag}\n`,
      );
    } else if (process.argv[2] === "dockerhub-status") {
      console.log(await dockerHubStatus(process.env));
    } else {
      console.log(await mainBuildOrder(process.env));
    }
  } catch {
    console.error(
      process.argv[2] === "dockerhub-status"
        ? "Cannot verify Docker Hub latest anonymously. Inspect the registry response before retrying."
        : "Cannot verify the GHCR image, main ancestry, or run order. Inspect the published and candidate indexes before retrying.",
    );
    process.exitCode = 1;
  }
}

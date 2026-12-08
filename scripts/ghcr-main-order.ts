import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { imageVerificationInput } from "./lib/mcp-registry.js";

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

// The image job holds the repository's GHCR writer lock throughout this check,
// promotion and digest read-back. Run numbers order builds within a commit.
export async function mainBuildOrder(
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
  checkAncestor = (previous: string, candidate: string) => {
    execFileSync("git", ["merge-base", "--is-ancestor", previous, candidate], {
      stdio: "ignore",
    });
  },
): Promise<"promote" | "superseded"> {
  const repo = z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .parse(env.GITHUB_REPOSITORY);
  const revision = imageVerificationInput.shape.revision.parse(env.GITHUB_SHA);
  const digest = imageVerificationInput.shape.digest.parse(env.IMAGE_DIGEST);
  const number = runNumber.parse(env.GITHUB_RUN_NUMBER);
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
  async function read(ref: string) {
    const response = await fetcher(base + ref, {
      headers: { Authorization: `Bearer ${token}`, Accept: indexType },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (
      ref === "latest" &&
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
    if (ref !== "latest")
      assert.equal(hash, ref, "Unexpected candidate digest");
    const { annotations } = index.parse(JSON.parse(bytes.toString("utf8")));
    assert.equal(
      annotations["org.opencontainers.image.source"],
      `https://github.com/${repo}`,
      "Unexpected image source",
    );
    return {
      revision: imageVerificationInput.shape.revision.parse(
        annotations[revisionKey],
      ),
      number: runNumber.optional().parse(annotations[runKey]),
    };
  }
  const candidate = await read(digest);
  assert(
    candidate?.revision === revision && candidate.number === number,
    "Candidate index does not identify this commit and workflow run number",
  );
  const previous = await read("latest");
  if (!previous) return "promote";
  if (previous.revision !== revision) {
    checkAncestor(previous.revision, revision);
    return "promote";
  }
  // Pre-cutover images have no run number. A later commit can upgrade one;
  // same-commit rebuilds must prove their order before changing latest.
  assert(
    previous.number,
    "Cannot order two builds of this commit without an existing run number",
  );
  return BigInt(previous.number) > BigInt(number) ? "superseded" : "promote";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    console.log(await mainBuildOrder(process.env));
  } catch {
    console.error(
      "Cannot verify the GHCR latest index, ancestry, or run order. Inspect the published and candidate indexes before retrying.",
    );
    process.exitCode = 1;
  }
}

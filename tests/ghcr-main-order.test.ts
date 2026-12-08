import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { mainBuildOrder } from "../scripts/ghcr-main-order.js";

const repository = "enthouan/trello-mcp";
const revision = "a".repeat(40);
const ancestor = "b".repeat(40);
const mediaType = "application/vnd.oci.image.index.v1+json";
const base = `https://ghcr.io/v2/${repository}/manifests/`;
function fixture(
  sha: string,
  number?: string,
  source = `https://github.com/${repository}`,
) {
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    manifests: [{ digest: `sha256:${"0".repeat(64)}` }],
    annotations: {
      "org.opencontainers.image.revision": sha,
      "org.opencontainers.image.source": source,
      "io.github.actions.run.number": number,
    },
  });
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  return {
    digest,
    response: () =>
      new Response(bytes, { headers: { "docker-content-digest": digest } }),
  };
}
function ordered(
  latest: Response,
  {
    number = "10",
    candidate = fixture(revision, number),
    checkAncestor = vi.fn(),
    candidateResponse = candidate.response(),
  }: {
    number?: string;
    candidate?: ReturnType<typeof fixture>;
    checkAncestor?: (previous: string, candidate: string) => void;
    candidateResponse?: Response;
  } = {},
) {
  return mainBuildOrder(
    {
      GITHUB_REPOSITORY: repository,
      GITHUB_ACTOR: "owner",
      GHCR_READ_TOKEN: "fixture",
      GITHUB_RUN_NUMBER: number,
      GITHUB_SHA: revision,
      IMAGE_DIGEST: candidate.digest,
    },
    async (url, options) => {
      const headers = new Headers(options?.headers);
      expect(options?.redirect).toBe("error");
      if (
        String(url) ===
        `https://ghcr.io/token?service=ghcr.io&scope=repository:${repository}:pull`
      ) {
        expect(headers.get("authorization")).toBe(
          `Basic ${Buffer.from("owner:fixture").toString("base64")}`,
        );
        return Response.json({ token: "pull" });
      }
      expect(headers.get("authorization")).toBe("Bearer pull");
      expect(headers.get("accept")).toBe(mediaType);
      if (String(url) === base + candidate.digest) return candidateResponse;
      expect(String(url)).toBe(`${base}latest`);
      return latest;
    },
    checkAncestor,
  );
}
function errorResponse(status: number, code: string) {
  return Response.json({ errors: [{ code }] }, { status });
}

describe("GHCR main build order", () => {
  it.each([
    ["9", "promote"],
    ["10", "promote"],
    ["11", "superseded"],
    ["9007199254740993", "superseded"],
  ])(
    "compares same-commit run %s numerically with run 10",
    async (previous, verdict) => {
      const checkAncestor = vi.fn();
      await expect(
        ordered(fixture(revision, previous).response(), { checkAncestor }),
      ).resolves.toBe(verdict);
      expect(checkAncestor).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, "99"])(
    "checks ancestry before advancing from a previous commit with run %s",
    async (previous) => {
      const checkAncestor = vi.fn();
      await expect(
        ordered(fixture(ancestor, previous).response(), { checkAncestor }),
      ).resolves.toBe("promote");
      expect(checkAncestor).toHaveBeenCalledWith(ancestor, revision);
      checkAncestor.mockImplementation(() => {
        throw new Error("not an ancestor");
      });
      await expect(
        ordered(fixture(ancestor, previous).response(), { checkAncestor }),
      ).rejects.toThrow("not an ancestor");
    },
  );
  it.each([undefined, "0", "not-decimal"])(
    "rejects ambiguous same-commit run %s",
    async (number) => {
      await expect(
        ordered(fixture(revision, number).response()),
      ).rejects.toThrow();
    },
  );
  it("accepts only an explicit missing latest tag during bootstrap", async () => {
    await expect(ordered(errorResponse(404, "MANIFEST_UNKNOWN"))).resolves.toBe(
      "promote",
    );
    for (const [status, code] of [
      [404, "NAME_UNKNOWN"],
      [403, "DENIED"],
      [500, "MANIFEST_UNKNOWN"],
    ] as const) {
      await expect(ordered(errorResponse(status, code))).rejects.toThrow();
    }
    await expect(
      ordered(errorResponse(404, "MANIFEST_UNKNOWN"), {
        candidateResponse: errorResponse(404, "MANIFEST_UNKNOWN"),
      }),
    ).rejects.toThrow();
  });
  it("rejects a mismatched candidate run, revision, digest or source", async () => {
    for (const candidate of [
      fixture(revision),
      fixture(revision, "12"),
      fixture(ancestor, "10"),
      fixture(revision, "10", "https://example.invalid/repository"),
    ]) {
      await expect(
        ordered(errorResponse(404, "MANIFEST_UNKNOWN"), { candidate }),
      ).rejects.toThrow();
    }
    await expect(
      ordered(errorResponse(404, "MANIFEST_UNKNOWN"), {
        candidateResponse: fixture(revision, "99").response(),
      }),
    ).rejects.toThrow("Unexpected candidate digest");
  });
  it("rejects a previous index with unverifiable digest or source", async () => {
    const response = fixture(revision, "12").response();
    response.headers.delete("docker-content-digest");
    await expect(ordered(response)).rejects.toThrow(
      "GHCR index digest mismatch",
    );
    await expect(
      ordered(
        fixture(
          ancestor,
          "10",
          "https://example.invalid/repository",
        ).response(),
      ),
    ).rejects.toThrow("Unexpected image source");
  });
});

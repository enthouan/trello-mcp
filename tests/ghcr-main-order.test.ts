import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  dockerHubStatus,
  mainBuildOrder,
  prepareMainImage,
} from "../scripts/ghcr-main-order.js";

const repository = "enthouan/trello-mcp";
const revision = "a".repeat(40);
const ancestor = "b".repeat(40);
const mediaType = "application/vnd.oci.image.index.v1+json";
const base = `https://ghcr.io/v2/${repository}/manifests/`;
function fixture(
  sha: string,
  number?: string,
  source = `https://github.com/${repository}`,
  version = "latest",
) {
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    manifests: [{ digest: `sha256:${"0".repeat(64)}` }],
    annotations: {
      "org.opencontainers.image.revision": sha,
      "org.opencontainers.image.version": version,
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
    reused = false,
    checkAncestor = vi.fn(),
    candidateResponse = candidate.response(),
  }: {
    number?: string;
    reused?: boolean;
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
      GITHUB_SHA: ancestor,
      BUILD_REVISION: revision,
      REUSED_DIGEST: reused ? candidate.digest : "",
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
    ["10", "current"],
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
  it("uses a reused image's original build order and never republishes identical bytes", async () => {
    const candidate = fixture(revision, "7");
    await expect(
      ordered(fixture(revision, "9").response(), { candidate, reused: true }),
    ).resolves.toBe("superseded");
    await expect(
      ordered(candidate.response(), { candidate, reused: true }),
    ).resolves.toBe("current");
    await expect(
      ordered(candidate.response(), { candidate, reused: true, number: "6" }),
    ).resolves.toBe("superseded");
    await expect(
      ordered(fixture(ancestor, "5").response(), { candidate, reused: true }),
    ).resolves.toBe("promote");
    await expect(
      ordered(fixture(revision, "9").response(), {
        candidate: fixture(revision, "12"),
        reused: true,
        number: "6",
      }),
    ).resolves.toBe("superseded");
  });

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

describe("Docker Hub status after a duplicate GHCR promotion", () => {
  const digest = fixture(revision).digest;
  const env = {
    GITHUB_REPOSITORY: repository,
    IMAGE_DIGEST: digest,
    BUILD_REVISION: revision,
  };

  it("requires recovery if latest changes during public graph verification", async () => {
    const hub = {
      tagDigest: vi
        .fn()
        .mockResolvedValueOnce(digest)
        .mockResolvedValueOnce(null),
      verify: vi.fn().mockResolvedValue({ digest, platforms: [] }),
    };
    await expect(dockerHubStatus(env, hub)).resolves.toBe("needs-copy");
    expect(hub.verify).toHaveBeenCalledWith({
      version: "latest",
      revision,
      digest,
    });
  });

  it("propagates registry read errors on lookup, graph verification and final tag read", async () => {
    const error = new Error("registry unavailable");
    for (const failingRead of ["lookup", "verify", "read-back"]) {
      const hub = {
        tagDigest: vi.fn().mockResolvedValue(digest),
        verify: vi.fn().mockResolvedValue({ digest, platforms: [] }),
      };
      if (failingRead === "lookup") hub.tagDigest.mockRejectedValueOnce(error);
      if (failingRead === "verify") hub.verify.mockRejectedValueOnce(error);
      if (failingRead === "read-back")
        hub.tagDigest
          .mockResolvedValueOnce(digest)
          .mockRejectedValueOnce(error);
      await expect(dockerHubStatus(env, hub)).rejects.toBe(error);
    }
  });
});

describe("serialized main image lookup", () => {
  const tag = `sha-${revision}`;
  const fallback = `main-sha-${revision}`;
  const main = fixture(revision, "7");
  const stable = fixture(
    revision,
    undefined,
    `https://github.com/${repository}`,
    "1.0.5",
  );
  const absent = () => errorResponse(404, "MANIFEST_UNKNOWN");
  function plan(
    lookup: Record<string, () => Response>,
    verify = vi.fn().mockResolvedValue({}),
  ) {
    const requests: string[] = [];
    const result = prepareMainImage(
      {
        GITHUB_SHA: ancestor,
        BUILD_REVISION: revision,
        GITHUB_REPOSITORY: repository,
        GITHUB_ACTOR: "owner",
        GHCR_READ_TOKEN: "fixture",
      },
      async (url) => {
        if (String(url).startsWith("https://ghcr.io/token?"))
          return Response.json({ token: "pull" });
        const ref = String(url).slice(base.length);
        requests.push(ref);
        const respond = lookup[ref];
        if (!respond) throw new Error(`Unexpected index read: ${ref}`);
        return respond();
      },
      { verify },
    );
    return { result, requests, verify };
  }
  it.each([tag, "latest"])(
    "reuses an already-promoted main index labeled %s after stable release repaired the shared SHA tag",
    async (indexVersion) => {
      const published = fixture(
        revision,
        "7",
        `https://github.com/${repository}`,
        indexVersion,
      );
      const { result, requests, verify } = plan({ latest: published.response });
      await expect(result).resolves.toEqual({ digest: published.digest });
      expect(requests).toEqual(["latest"]);
      expect(verify).toHaveBeenCalledWith({
        version: "latest",
        revision,
        digest: published.digest,
      });
    },
  );
  it("uses the exact selected commit even when the event SHA has advanced", async () => {
    const { result, verify } = plan({
      latest: fixture(ancestor, "8").response,
      [tag]: main.response,
    });
    await expect(result).resolves.toEqual({ digest: main.digest });
    expect(verify).toHaveBeenCalledWith({
      version: "latest",
      revision,
      digest: main.digest,
    });
  });
  it("allows a new build only after an unambiguous missing exact SHA image", async () => {
    await expect(
      plan({ latest: absent, [tag]: absent }).result,
    ).resolves.toEqual({ buildTag: `ghcr.io/${repository}:${tag}` });
    for (const response of [
      () => errorResponse(404, "NAME_UNKNOWN"),
      () => errorResponse(401, "DENIED"),
      () => errorResponse(503, "MANIFEST_UNKNOWN"),
      () => new Response("<html>", { status: 404 }),
    ]) {
      await expect(
        plan({ latest: absent, [tag]: response }).result,
      ).rejects.toThrow();
    }
    await expect(
      plan({ latest: absent, [tag]: fixture(ancestor, "2").response }).result,
    ).rejects.toThrow("another revision");
  });
  it("treats an incomplete image or conflicting platform/ownership as a failure, never absence", async () => {
    const fail = vi.fn().mockRejectedValue(new Error("invalid arm64 image"));
    await expect(
      plan({ latest: absent, [tag]: main.response }, fail).result,
    ).rejects.toThrow("invalid arm64 image");
    await expect(plan({ latest: main.response }, fail).result).rejects.toThrow(
      "invalid arm64 image",
    );
  });
  it("preserves the stable-owned SHA tag when the main build still needs promotion", async () => {
    const lookup = {
      latest: fixture(ancestor, "4").response,
      [tag]: stable.response,
      "1.0.5": stable.response,
    };
    const fresh = plan({ ...lookup, [fallback]: absent });
    await expect(fresh.result).resolves.toEqual({
      buildTag: `ghcr.io/${repository}:${fallback}`,
    });
    expect(fresh.verify).toHaveBeenCalledWith({
      version: "1.0.5",
      revision,
      digest: stable.digest,
    });
    const retry = plan({ ...lookup, [fallback]: main.response });
    await expect(retry.result).resolves.toEqual({ digest: main.digest });
    expect(retry.verify).toHaveBeenLastCalledWith({
      version: "latest",
      revision,
      digest: main.digest,
    });
    await expect(
      plan({ ...lookup, "1.0.5": main.response }).result,
    ).rejects.toThrow("Conflicting exact release tag");
  });
});

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  imageName,
  ownershipLabel,
  parseReleaseTags,
  prepareImage,
  publishAndVerify,
  registryEntry,
  repairImageTags,
  repository,
  serverName,
  stableRelease,
  TransientRegistryLookupError,
  validateManifest,
  verifyImage,
  versionUrl,
} from "../scripts/lib/mcp-registry.js";
import { verifyImageCommand } from "../scripts/verify-image.js";

const read = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");
const rawManifest = JSON.parse(await read("server.json"));
const packageVersion = JSON.parse(await read("package.json")).version;
const schema = JSON.parse(
  await read("scripts/schemas/mcp-server-2025-12-11.schema.json"),
);
const manifest = validateManifest(rawManifest, packageVersion, schema);
const revision = "a".repeat(40);
const event = {
  eventName: "push",
  ref: `refs/tags/v${manifest.version}`,
  repository,
};
const apiPayload = (server: unknown = manifest, status = "active") => ({
  server,
  _meta: {
    "io.modelcontextprotocol.registry/official": {
      status,
      publishedAt: "2026-10-08T00:00:00Z",
    },
  },
});
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("official Registry release contract", () => {
  it("validates the manifest against the official schema and exact release version", () => {
    expect(
      validateManifest(rawManifest, packageVersion, schema, packageVersion),
    ).toEqual(rawManifest);
    expect(versionUrl(manifest)).toContain(
      "io.github.enthouan%2Ftrello-mcp/versions/",
    );
  });

  it.each([
    { eventName: "pull_request" },
    { eventName: "workflow_dispatch" },
    { eventName: "release" },
    { ref: "refs/heads/main" },
    { ref: "refs/tags/v1.2.3-rc.1" },
    { ref: "refs/tags/v1.2.3+build" },
    { ref: "refs/tags/v01.2.3" },
    { ref: "refs/tags/v1.2" },
    { repository: "someone/trello-mcp" },
  ])("does not publish for %j", (override) => {
    expect(stableRelease({ ...event, ...override })).toBeUndefined();
  });

  it("permits only a canonical stable tag push", () => {
    expect(stableRelease(event)).toBe(manifest.version);
  });

  it("rejects tag, package, and image version drift", () => {
    expect(() =>
      validateManifest(rawManifest, packageVersion, schema, "9.9.9"),
    ).toThrow("must agree");
    expect(() => validateManifest(rawManifest, "9.9.9", schema)).toThrow(
      "must agree",
    );
    const wrongImage = structuredClone(rawManifest);
    wrongImage.packages[0].identifier = `${imageName}:latest`;
    expect(() => validateManifest(wrongImage, packageVersion, schema)).toThrow(
      "must agree",
    );
  });

  it("rejects real credential values, HTTP transport, unexpected configuration, and invalid schema fields", () => {
    for (const mutate of [
      (value: typeof rawManifest) => {
        value.packages[0].environmentVariables[1].value = "credential-sentinel";
      },
      (value: typeof rawManifest) => {
        value.packages[0].environmentVariables[2].isSecret = false;
      },
      (value: typeof rawManifest) => {
        value.packages[0].transport.type = "streamable-http";
      },
      (value: typeof rawManifest) => {
        value.packages[0].environmentVariables.push({
          name: "PORT",
          value: "3000",
        });
      },
      (value: typeof rawManifest) => {
        value.websiteUrl = "not a URL";
      },
      (value: typeof rawManifest) => {
        value.description = "x".repeat(101);
      },
    ]) {
      const value = structuredClone(rawManifest);
      mutate(value);
      expect(() => validateManifest(value, packageVersion, schema)).toThrow();
    }
  });
});

describe("anonymous exact Registry lookup", () => {
  it("treats only HTTP 404 as absent", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({}, 404));
    await expect(registryEntry(manifest, fetcher)).resolves.toBe("absent");
    expect(fetcher).toHaveBeenCalledWith(
      `${versionUrl(manifest)}?include_deleted=true`,
      expect.objectContaining({ redirect: "error" }),
    );
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });

  it.each([401, 403, 408, 429, 500, 503])(
    "fails on HTTP %i instead of attempting publication",
    async (status) => {
      await expect(
        registryEntry(
          manifest,
          vi.fn<typeof fetch>().mockResolvedValue(reply({}, status)),
        ),
      ).rejects.toThrow(`HTTP ${status}`);
    },
  );

  it("matches all publisher metadata independently of JSON object key order", async () => {
    const reordered = Object.fromEntries(Object.entries(manifest).reverse());
    await expect(
      registryEntry(
        manifest,
        vi.fn<typeof fetch>().mockResolvedValue(reply(apiPayload(reordered))),
      ),
    ).resolves.toBe("identical");
  });

  it.each([
    { ...manifest, description: "Changed metadata" },
    { ...manifest, unexpected: "field" },
    { ...manifest, packages: [] },
  ])("fails closed on conflicting publisher metadata", async (other) => {
    await expect(
      registryEntry(
        manifest,
        vi.fn<typeof fetch>().mockResolvedValue(reply(apiPayload(other))),
      ),
    ).rejects.toThrow("Conflicting Registry metadata");
  });

  it("rejects malformed responses, non-active entries, and network errors", async () => {
    for (const body of [
      {},
      apiPayload(manifest, "deleted"),
      apiPayload(manifest, "deprecated"),
    ]) {
      await expect(
        registryEntry(
          manifest,
          vi.fn<typeof fetch>().mockResolvedValue(reply(body)),
        ),
      ).rejects.toThrow();
    }
    await expect(
      registryEntry(
        manifest,
        vi
          .fn<typeof fetch>()
          .mockRejectedValue(new Error("network unavailable")),
      ),
    ).rejects.toThrow(TransientRegistryLookupError);
  });

  it("distinguishes transient HTTP/body failures from invalid JSON", async () => {
    for (const status of [408, 429, 500, 503]) {
      await expect(
        registryEntry(manifest, async () => reply({}, status)),
      ).rejects.toThrow(TransientRegistryLookupError);
    }
    const interrupted = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("connection lost"));
        },
      }),
    );
    await expect(
      registryEntry(manifest, async () => interrupted),
    ).rejects.toThrow(TransientRegistryLookupError);
    await expect(
      registryEntry(manifest, async () => new Response("invalid JSON")),
    ).rejects.toThrow(SyntaxError);
  });
});

function imageFixture(
  options: {
    badLabel?: boolean;
    missingPlatform?: boolean;
    extraPlatform?: boolean;
    duplicatePlatform?: boolean;
    duplicateAttestation?: boolean;
    wrongPredicate?: boolean;
    badIndex?: boolean;
    badVersion?: boolean;
    badRevision?: boolean;
    version?: string;
    revision?: string;
    missingAttestation?: boolean;
    missingSbom?: boolean;
    minimumProvenance?: boolean;
    emptyBuildConfig?: boolean;
    wrongBuildType?: boolean;
    wrongSubject?: boolean;
    wrongReference?: boolean;
    wrongManifestSubject?: boolean;
    badSbom?: boolean;
    unnamedPackages?: boolean;
    emptySbom?: boolean;
    badSource?: boolean;
    badUser?: boolean;
    badCommand?: boolean;
    badEntrypoint?: boolean;
    missingEntrypoint?: boolean;
    badWorkingDir?: boolean;
    missingWorkingDir?: boolean;
    corruptLayer?: boolean;
    legacyAttestation?: boolean;
    provenanceV1?: boolean;
  } = {},
) {
  const objects = new Map<string, string>();
  const store = (kind: string, value: unknown) => {
    const body = JSON.stringify(value);
    const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    objects.set(`${kind}/${digest}`, body);
    return digest;
  };
  const platforms = (
    options.missingPlatform
      ? ["amd64"]
      : options.extraPlatform
        ? ["amd64", "arm64", "ppc64le"]
        : ["amd64", "arm64"]
  ).map((architecture) => {
    const config = store("blobs", {
      architecture,
      os: "linux",
      config: {
        User: options.badUser ? "root" : "node",
        Cmd: options.badCommand ? ["sh"] : ["node", "dist/index.js"],
        ...(options.missingEntrypoint
          ? {}
          : {
              Entrypoint: options.badEntrypoint
                ? ["sh", "-c"]
                : ["docker-entrypoint.sh"],
            }),
        ...(options.missingWorkingDir
          ? {}
          : { WorkingDir: options.badWorkingDir ? "/" : "/app" }),
        Labels: {
          ...(options.badLabel ? {} : { [ownershipLabel]: serverName }),
          "org.opencontainers.image.version": options.badVersion
            ? "0.0.0"
            : (options.version ?? manifest.version),
          "org.opencontainers.image.revision": options.badRevision
            ? "b".repeat(40)
            : (options.revision ?? revision),
          "org.opencontainers.image.source": options.badSource
            ? "https://example.invalid/other"
            : `https://github.com/${repository}`,
        },
      },
    });
    return {
      digest: store("manifests", { config: { digest: config } }),
      platform: { os: "linux", architecture },
    };
  });
  const attestations = platforms.flatMap((platform, index) => {
    if (options.missingAttestation && index === 1) return [];
    const statement = (
      predicateType: string,
      predicate: Record<string, unknown>,
    ) => {
      const digest = store("blobs", {
        _type: "https://in-toto.io/Statement/v1",
        subject: [
          {
            name: "_",
            digest: {
              sha256: options.wrongSubject
                ? "e".repeat(64)
                : platform.digest.slice(7),
            },
          },
        ],
        predicateType,
        predicate,
      });
      if (options.corruptLayer) objects.set(`blobs/${digest}`, "{}");
      return {
        digest,
        mediaType: "application/vnd.in-toto+json",
        annotations: {
          "in-toto.io/predicate-type": options.wrongPredicate
            ? "https://example.invalid/predicate"
            : predicateType,
        },
      };
    };
    const build = {
      buildType: "https://mobyproject.org/buildkit@v1",
      ...(options.minimumProvenance
        ? {}
        : {
            buildConfig: {
              llbDefinition: options.emptyBuildConfig
                ? []
                : [{ id: "step0", op: {} }],
            },
          }),
    };
    const provenance = options.provenanceV1
      ? {
          buildDefinition: {
            buildType: options.wrongBuildType
              ? build.buildType
              : "https://github.com/moby/buildkit/blob/master/docs/attestations/slsa-definitions.md",
            internalParameters: { buildConfig: build.buildConfig },
          },
        }
      : build;
    const layers = [
      statement(
        `https://slsa.dev/provenance/${options.provenanceV1 ? "v1" : "v0.2"}`,
        provenance,
      ),
    ];
    if (!options.missingSbom)
      layers.push(
        statement("https://spdx.dev/Document", {
          SPDXID: options.badSbom ? "invalid" : "SPDXRef-DOCUMENT",
          spdxVersion: "SPDX-2.3",
          packages: options.emptySbom
            ? []
            : options.unnamedPackages
              ? [{}]
              : [{ name: "node" }],
        }),
      );
    return [
      {
        digest: store("manifests", {
          layers,
          ...(options.legacyAttestation
            ? {}
            : {
                artifactType:
                  "application/vnd.docker.attestation.manifest.v1+json",
                subject: {
                  digest: options.wrongManifestSubject
                    ? `sha256:${"f".repeat(64)}`
                    : platform.digest,
                },
              }),
        }),
        platform: { os: "unknown", architecture: "unknown" },
        annotations: {
          "vnd.docker.reference.type": "attestation-manifest",
          "vnd.docker.reference.digest": options.wrongReference
            ? `sha256:${"e".repeat(64)}`
            : platform.digest,
        },
      },
    ];
  });
  const digest = store("manifests", {
    annotations: options.badIndex ? {} : { [ownershipLabel]: serverName },
    manifests: [
      ...platforms,
      ...attestations,
      ...(options.duplicatePlatform ? [platforms[0]] : []),
      ...(options.duplicateAttestation ? [attestations[0]] : []),
    ],
  });
  objects.set(
    `manifests/${options.version ?? manifest.version}`,
    objects.get(`manifests/${digest}`) ?? "",
  );
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const value = String(url);
    if (value.startsWith("https://ghcr.io/token?"))
      return reply({ token: "anonymous-pull-token" });
    const path = value.replace(`https://ghcr.io/v2/${repository}/`, "");
    const body = objects.get(path);
    return body ? new Response(body) : reply({}, 404);
  });
  return { fetcher, digest, objects };
}

describe("public immutable image verification", () => {
  it("verifies both image architectures, ownership, revision, and digest", async () => {
    const fixture = imageFixture();
    await expect(
      verifyImage(manifest, revision, fixture.digest, fixture.fetcher),
    ).resolves.toBe(fixture.digest);
    expect(
      fixture.fetcher.mock.calls.filter(([url]) =>
        String(url).includes("/blobs/"),
      ),
    ).toHaveLength(6);
  });

  it("returns absence only for a missing top-level version manifest", async () => {
    const fixture = imageFixture();
    fixture.objects.delete(`manifests/${manifest.version}`);
    await expect(
      verifyImage(manifest, revision, undefined, fixture.fetcher),
    ).resolves.toBeUndefined();
  });

  it.each([
    { badLabel: true },
    { badIndex: true },
    { missingPlatform: true },
    { extraPlatform: true },
    { duplicatePlatform: true },
    { duplicateAttestation: true },
    { wrongPredicate: true },
    { badRevision: true },
    { badVersion: true },
    { missingAttestation: true },
    { missingSbom: true },
    { minimumProvenance: true },
    { minimumProvenance: true, provenanceV1: true },
    { emptyBuildConfig: true },
    { wrongBuildType: true, provenanceV1: true },
    { wrongSubject: true },
    { wrongReference: true },
    { wrongManifestSubject: true },
    { badSbom: true },
    { unnamedPackages: true },
    { emptySbom: true },
    { badSource: true },
    { badUser: true },
    { badCommand: true },
    { badEntrypoint: true },
    { missingEntrypoint: true },
    { badWorkingDir: true },
    { missingWorkingDir: true },
    { corruptLayer: true },
  ])("rejects an existing invalid image: %j", async (options) => {
    const fixture = imageFixture(options);
    await expect(
      verifyImage(manifest, revision, undefined, fixture.fetcher),
    ).rejects.toThrow();
    await expect(
      verifyImageCommand(imageArgs(fixture.digest), fixture.fetcher),
    ).rejects.toThrow();
  });

  it.each([{ legacyAttestation: true }, { provenanceV1: true }])(
    "accepts valid BuildKit attestation formats: %j",
    async (options) => {
      const fixture = imageFixture(options);
      await expect(
        verifyImage(manifest, revision, fixture.digest, fixture.fetcher),
      ).resolves.toBe(fixture.digest);
    },
  );

  it("rejects a changed image digest and damaged referenced blobs", async () => {
    const fixture = imageFixture();
    await expect(
      verifyImage(
        manifest,
        revision,
        `sha256:${"0".repeat(64)}`,
        fixture.fetcher,
      ),
    ).rejects.toThrow("digest");
    const blob = [...fixture.objects.keys()].find((key) =>
      key.startsWith("blobs/"),
    );
    if (!blob) throw new Error("Missing fixture blob");
    fixture.objects.set(blob, "{}");
    await expect(
      verifyImage(manifest, revision, undefined, fixture.fetcher),
    ).rejects.toThrow("digest");
  });

  it("does not interpret token or registry failures as an absent image", async () => {
    await expect(
      verifyImage(
        manifest,
        revision,
        undefined,
        vi.fn<typeof fetch>().mockResolvedValue(reply({}, 403)),
      ),
    ).rejects.toThrow("HTTP 403");
    const fixture = imageFixture();
    fixture.fetcher
      .mockImplementationOnce(async () => reply({ token: "anonymous" }))
      .mockImplementationOnce(async () => reply({}, 500));
    await expect(
      verifyImage(manifest, revision, undefined, fixture.fetcher),
    ).rejects.toThrow("HTTP 500");
  });
});

function imageArgs(digest: string, version = manifest.version): string[] {
  return ["--version", version, "--revision", revision, "--digest", digest];
}

describe("read-only operator image verification", () => {
  it("reports both platforms and the limits of metadata verification using only anonymous GETs", async () => {
    // Explicit inputs work independently of this checkout's manifest version.
    const fixture = imageFixture({ version: "2.3.4", provenanceV1: true });
    const evidence = JSON.parse(
      await verifyImageCommand(
        imageArgs(fixture.digest, "2.3.4"),
        fixture.fetcher,
      ),
    );
    expect(evidence).toMatchObject({
      image: `${imageName}@${fixture.digest}`,
      version: "2.3.4",
      revision,
      digest: fixture.digest,
    });
    expect(
      evidence.platforms.map(
        (platform: { platform: string }) => platform.platform,
      ),
    ).toEqual(["linux/amd64", "linux/arm64"]);
    for (const platform of evidence.platforms) {
      expect(platform).toMatchObject({
        digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        configDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        configuration: {
          user: "node",
          entrypoint: ["docker-entrypoint.sh"],
          command: ["node", "dist/index.js"],
          workingDirectory: "/app",
        },
        sbom: { spdxVersion: "SPDX-2.3", packages: 1 },
        provenance: {
          predicateType: "https://slsa.dev/provenance/v1",
          buildSteps: 1,
        },
      });
      expect(platform.attestationManifests).toHaveLength(1);
    }
    expect(evidence.publisherAuthentication).toContain("Not verified");
    expect(evidence.limitations).toContain("No filesystem layer download");
    expect(evidence.limitations).toContain("SBOM completeness");
    expect(fixture.fetcher).toHaveBeenCalledTimes(12);
    for (const [url, init] of fixture.fetcher.mock.calls) {
      expect(String(url)).toMatch(
        /^https:\/\/ghcr\.io\/(token\?|v2\/enthouan\/trello-mcp\/(manifests|blobs)\/)/,
      );
      expect(init?.method ?? "GET").toBe("GET");
      expect(init?.body).toBeUndefined();
    }
    expect(fixture.fetcher.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it.each([
    [],
    ["--version", "1.0.3"],
    ...["latest", "v1.0.3", "01.0.3", "1.0.3-rc.1", "../other"].map((value) =>
      imageArgs(`sha256:${"a".repeat(64)}`, value),
    ),
    ...["abc", "A".repeat(40), "g".repeat(40)].map((value) => [
      "--version",
      "1.0.3",
      "--revision",
      value,
      "--digest",
      `sha256:${"a".repeat(64)}`,
    ]),
    ...[
      "sha256:abc",
      "a".repeat(64),
      `sha512:${"a".repeat(64)}`,
      `sha256:${"A".repeat(64)}`,
    ].map((value) => imageArgs(value)),
    [...imageArgs(`sha256:${"a".repeat(64)}`), "--publish"],
    [...imageArgs(`sha256:${"a".repeat(64)}`), "--version", "1.0.4"],
    [...imageArgs(`sha256:${"a".repeat(64)}`), "extra"],
  ])("rejects invalid arguments before network access: %j", async (...args) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(verifyImageCommand(args, fetcher)).rejects.toThrow("Usage:");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails for absence, a mismatched index, or corrupt referenced manifests", async () => {
    const fixture = imageFixture();
    await expect(
      verifyImageCommand(
        imageArgs(`sha256:${"0".repeat(64)}`),
        fixture.fetcher,
      ),
    ).rejects.toThrow("digest");
    const index = JSON.parse(
      fixture.objects.get(`manifests/${fixture.digest}`) ?? "",
    );
    fixture.objects.set(`manifests/${index.manifests[0].digest}`, "{}");
    await expect(
      verifyImageCommand(imageArgs(fixture.digest), fixture.fetcher),
    ).rejects.toThrow("digest");
    fixture.objects.delete(`manifests/${manifest.version}`);
    await expect(
      verifyImageCommand(imageArgs(fixture.digest), fixture.fetcher),
    ).rejects.toThrow("not publicly available");
  });

  it.each([401, 403, 429, 500, "network", "malformed"] as const)(
    "fails on token or image read errors: %s",
    async (failure) => {
      for (const phase of ["token", "image"]) {
        const fixture = imageFixture();
        if (phase === "image")
          fixture.fetcher.mockImplementationOnce(async () =>
            reply({ token: "anonymous" }),
          );
        fixture.fetcher.mockImplementationOnce(async () => {
          if (failure === "network") throw new Error("network unavailable");
          return failure === "malformed"
            ? new Response("not JSON")
            : reply({}, failure);
        });
        await expect(
          verifyImageCommand(imageArgs(fixture.digest), fixture.fetcher),
        ).rejects.toThrow();
      }
    },
  );

  it("runs the CLI without release or Trello setup, writes no release outputs, and exits nonzero on failure", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "trello-image-verification-"),
    );
    const fixture = imageFixture();
    const preload = join(directory, "fetch.mjs");
    const output = join(directory, "release-output");
    try {
      await writeFile(
        preload,
        `
        const objects = new Map(${JSON.stringify([...fixture.objects])});
        globalThis.fetch = async (url, init) => {
          if ((init?.method ?? 'GET') !== 'GET' || init?.body) throw new Error('Unexpected write');
          if (url === 'https://ghcr.io/token?service=ghcr.io&scope=repository:enthouan/trello-mcp:pull')
            return Response.json({ token: 'anonymous' });
          const prefix = 'https://ghcr.io/v2/enthouan/trello-mcp/';
          if (!url.startsWith(prefix)) throw new Error('Unexpected network call');
          return new Response(objects.get(url.slice(prefix.length)) ?? '{}', { status: objects.has(url.slice(prefix.length)) ? 200 : 404 });
        };
      `,
      );
      const run = (args: string[]) =>
        spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--import",
            preload,
            "scripts/verify-image.ts",
            ...args,
          ],
          {
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: output,
            },
            timeout: 15_000,
          },
        );
      const success = run(imageArgs(fixture.digest));
      expect(success.status, success.stderr).toBe(0);
      expect(JSON.parse(success.stdout).digest).toBe(fixture.digest);
      for (const args of [[], imageArgs(fixture.digest, "9.9.9")]) {
        const failure = run(args);
        expect(failure.status).toBe(1);
        expect(failure.stdout).toBe("");
        expect(failure.stderr).toContain("Image verification failed");
      }
      await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
      // The operator entrypoint must not import release setup or execution paths.
      const source = await read("scripts/verify-image.ts");
      expect(source).not.toMatch(
        /child_process|src\/trello|GITHUB_|repairImageTags|publishAndVerify|registryEntry/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("Registry preflight before image builds", () => {
  const setup = (
    registryResponse: () => Response = () => reply({}, 404),
    imageOptions: Parameters<typeof imageFixture>[0] = {},
  ) => {
    const fixture = imageFixture(imageOptions);
    const fetcher = vi.fn<typeof fetch>(async (url, init) =>
      String(url) === `${versionUrl(manifest)}?include_deleted=true`
        ? registryResponse()
        : fixture.fetcher(url, init),
    );
    const prepare = () => prepareImage(manifest, revision, fetcher);
    return { fixture, fetcher, prepare };
  };

  it("allows a build only after the Registry and exact image both return 404", async () => {
    const context = setup();
    context.fixture.objects.delete(`manifests/${manifest.version}`);
    await expect(context.prepare()).resolves.toBeUndefined();
    expect(context.fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${versionUrl(manifest)}?include_deleted=true`,
      `https://ghcr.io/token?service=ghcr.io&scope=repository:${repository}:pull`,
      `https://ghcr.io/v2/${repository}/manifests/${manifest.version}`,
    ]);
  });

  it("refuses to rebuild a missing image for an already published Registry version", async () => {
    const context = setup(() => reply(apiPayload()));
    context.fixture.objects.delete(`manifests/${manifest.version}`);
    await expect(context.prepare()).rejects.toThrow("do not rebuild");
  });

  it.each([false, true])(
    "verifies and reuses an existing image (Registry entry exists: %s)",
    async (published) => {
      const context = setup(() =>
        published ? reply(apiPayload()) : reply({}, 404),
      );
      await expect(context.prepare()).resolves.toBe(context.fixture.digest);
      expect(context.fetcher.mock.calls[0]?.[0]).toBe(
        `${versionUrl(manifest)}?include_deleted=true`,
      );
      expect(context.fixture.fetcher).toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "rejects an untrusted existing image (Registry entry exists: %s)",
    async (published) => {
      const context = setup(
        () => (published ? reply(apiPayload()) : reply({}, 404)),
        { missingSbom: true },
      );
      await expect(context.prepare()).rejects.toThrow("SPDX SBOM");
    },
  );

  it.each([
    ["conflict", () => reply(apiPayload({ ...manifest, title: "Changed" }))],
    ["deleted", () => reply(apiPayload(manifest, "deleted"))],
    ["deprecated", () => reply(apiPayload(manifest, "deprecated"))],
    ["null", () => reply(null)],
    ["missing metadata", () => reply({ server: manifest })],
    ["invalid JSON", () => new Response("invalid JSON")],
    ["HTTP 204", () => new Response(null, { status: 204 })],
    ...[301, 401, 403, 408, 429, 500, 503].map(
      (status) => [`HTTP ${status}`, () => reply({}, status)] as const,
    ),
    [
      "network failure",
      () => {
        throw new Error("network unavailable");
      },
    ],
  ] as const)(
    "stops on Registry %s before any image lookup or build permission",
    async (_scenario, response) => {
      const context = setup(response);
      await expect(context.prepare()).rejects.toThrow();
      expect(context.fetcher).toHaveBeenCalledTimes(1);
      expect(context.fixture.fetcher).not.toHaveBeenCalled();
    },
  );

  it("does not treat an unsuccessful image lookup as permission to build", async () => {
    const context = setup();
    context.fixture.fetcher.mockResolvedValue(reply({}, 503));
    await expect(context.prepare()).rejects.toThrow("HTTP 503");
  });
});

describe("remote annotated release tags", () => {
  it("keeps peeled commits only for paired, canonical annotated releases", () => {
    const tags = parseReleaseTags(
      [
        `${"b".repeat(40)}\trefs/tags/v1.0.3`,
        `${revision}\trefs/tags/v1.0.3^{}`,
        `${revision}\trefs/tags/v1.0.4`,
        `${revision}\trefs/tags/v1.0.5-rc.1^{}`,
        `${revision}\trefs/tags/v01.0.5^{}`,
        `${revision}\trefs/tags/not-a-release^{}`,
      ].join("\n"),
    );
    expect(tags).toEqual(new Map([["v1.0.3", revision]]));
    expect(parseReleaseTags("\n")).toEqual(new Map());
  });

  it.each([
    "truncated response",
    `bad-sha\trefs/tags/v1.0.3`,
    `${revision}\trefs/tags/v1.0.3^{}`,
    `${revision}\trefs/tags/v1.0.3\n${revision}\trefs/tags/v1.0.3`,
  ])("rejects malformed, incomplete, or duplicate remote refs", (raw) => {
    expect(() => parseReleaseTags(raw)).toThrow();
  });
});

describe("release image alias recovery", () => {
  // Keep older and newer patches in the same minor line even when the package version changes.
  const version = "1.0.5";
  const releaseManifest: typeof manifest = {
    ...manifest,
    version,
    packages: [
      { ...manifest.packages[0], identifier: `${imageName}:${version}` },
    ],
  };

  const setup = () => {
    const fixture = imageFixture({ version });
    const publishAlias = vi.fn(async (tag: string, digest: string) => {
      const body = fixture.objects.get(`manifests/${digest}`);
      if (!body) throw new Error("Unknown source digest");
      fixture.objects.set(`manifests/${tag}`, body);
    });
    const releaseTags = new Map([[`v${version}`, revision]]);
    const options = {
      releaseTags: vi.fn(async () => releaseTags),
      publishAlias,
    };
    const repair = () =>
      repairImageTags(
        releaseManifest,
        revision,
        fixture.digest,
        options,
        fixture.fetcher,
      );
    const addAlias = (tag: string, other: ReturnType<typeof imageFixture>) => {
      for (const [key, value] of other.objects) {
        if (key !== `manifests/${version}`) fixture.objects.set(key, value);
      }
      fixture.objects.set(
        `manifests/${tag}`,
        other.objects.get(`manifests/${other.digest}`) ?? "",
      );
    };
    return { fixture, publishAlias, releaseTags, options, repair, addAlias };
  };

  it("repairs missing aliases from the existing index and is a verified no-op on rerun", async () => {
    const context = setup();
    const exact = context.fixture.objects.get(`manifests/${version}`);
    await context.repair();
    expect(context.publishAlias.mock.calls).toEqual([
      [`sha-${revision}`, context.fixture.digest],
      ["1.0", context.fixture.digest],
    ]);
    expect(context.fixture.objects.get(`manifests/${version}`)).toBe(exact);
    context.publishAlias.mockClear();
    await context.repair();
    expect(context.publishAlias).not.toHaveBeenCalled();
  });

  it("recovers after only one alias was written", async () => {
    const context = setup();
    context.publishAlias
      .mockImplementationOnce(async (tag, digest) => {
        context.fixture.objects.set(
          `manifests/${tag}`,
          context.fixture.objects.get(`manifests/${digest}`) ?? "",
        );
      })
      .mockRejectedValueOnce(new Error("registry unavailable"));
    await expect(context.repair()).rejects.toThrow("registry unavailable");
    expect(context.fixture.objects.has(`manifests/sha-${revision}`)).toBe(true);
    expect(context.fixture.objects.has("manifests/1.0")).toBe(false);
    context.publishAlias.mockClear();
    await context.repair();
    expect(context.publishAlias).toHaveBeenCalledExactlyOnceWith(
      "1.0",
      context.fixture.digest,
    );
  });

  it("repairs a stale minor and a same-commit main-build alias", async () => {
    const context = setup();
    context.addAlias(
      "1.0",
      imageFixture({ version: "1.0.2", revision: "b".repeat(40) }),
    );
    context.addAlias(`sha-${revision}`, imageFixture({ version: "latest" }));
    await context.repair();
    expect(context.publishAlias).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "preserves the minor line for a newer remote release (alias present: %s)",
    async (present) => {
      const context = setup();
      context.releaseTags.set("v1.0.10", "b".repeat(40));
      if (present)
        context.addAlias(
          "1.0",
          imageFixture({ version: "1.0.10", revision: "b".repeat(40) }),
        );
      const before = context.fixture.objects.get("manifests/1.0");
      await context.repair();
      expect(context.fixture.objects.get("manifests/1.0")).toBe(before);
      expect(context.publishAlias).toHaveBeenCalledExactlyOnceWith(
        `sha-${revision}`,
        context.fixture.digest,
      );
    },
  );

  it("also preserves a newer published minor if its remote Git tag is missing", async () => {
    const context = setup();
    context.addAlias(
      "1.0",
      imageFixture({ version: "1.0.10", revision: "b".repeat(40) }),
    );
    const results = await context.repair();
    expect(results).toContain("1.0: preserved newer 1.0.10");
    expect(context.publishAlias).toHaveBeenCalledTimes(1);
  });

  it("ignores prereleases, non-release tags, and other minor lines for minor ownership", async () => {
    const context = setup();
    for (const tag of ["v1.0.10-rc.1", "1.0.10", "v1.1.0", "v2.0.0"])
      context.releaseTags.set(tag, revision);
    await context.repair();
    expect(context.publishAlias).toHaveBeenCalledTimes(2);
  });

  it("fails before remote tag lookup or alias writes when the exact artifact is missing", async () => {
    const context = setup();
    context.fixture.objects.delete(`manifests/${version}`);
    await expect(context.repair()).rejects.toThrow("verified exact");
    expect(context.options.releaseTags).not.toHaveBeenCalled();
    expect(context.publishAlias).not.toHaveBeenCalled();
  });

  it.each([undefined, "b".repeat(40)])(
    "fails before alias reads or writes if the current remote tag is missing or moved (%s)",
    async (remoteRevision) => {
      const context = setup();
      context.releaseTags.clear();
      if (remoteRevision)
        context.releaseTags.set(`v${version}`, remoteRevision);
      await expect(context.repair()).rejects.toThrow(
        "remote annotated release tag",
      );
      expect(context.options.releaseTags).toHaveBeenCalledTimes(1);
      expect(
        context.fixture.fetcher.mock.calls.map(([url]) => url),
      ).not.toContain(
        `https://ghcr.io/v2/${repository}/manifests/sha-${revision}`,
      );
      expect(context.publishAlias).not.toHaveBeenCalled();
    },
  );

  it("checks fresh remote tags again on retry and stops when the remote is unavailable", async () => {
    const context = setup();
    await context.repair();
    context.publishAlias.mockClear();
    context.options.releaseTags.mockRejectedValueOnce(
      new Error("remote unavailable"),
    );
    await expect(context.repair()).rejects.toThrow("remote unavailable");
    expect(context.options.releaseTags).toHaveBeenCalledTimes(2);
    expect(context.publishAlias).not.toHaveBeenCalled();
  });

  it("rejects a commit alias from another revision and an unconfirmed write", async () => {
    const context = setup();
    context.addAlias(
      `sha-${revision}`,
      imageFixture({ version: "latest", revision: "b".repeat(40) }),
    );
    await expect(context.repair()).rejects.toThrow("different source revision");
    expect(context.publishAlias).not.toHaveBeenCalled();
    context.fixture.objects.delete(`manifests/sha-${revision}`);
    context.publishAlias.mockImplementation(async () => undefined);
    await expect(context.repair()).rejects.toThrow("HTTP 404");
  });
});

describe("publication and recovery ordering", () => {
  const operations = () => ({
    verifyArtifact: vi.fn(async () => undefined),
    lookup: vi
      .fn<() => Promise<"absent" | "identical">>()
      .mockResolvedValue("identical"),
    validate: vi.fn(async () => undefined),
    authenticate: vi.fn(async () => undefined),
    publish: vi.fn(async () => undefined),
    sleep: vi.fn(async () => undefined),
  });

  it("skips authentication and publishing only after image and complete payload verification", async () => {
    const ops = operations();
    await expect(publishAndVerify(ops)).resolves.toBe("already published");
    expect(ops.verifyArtifact.mock.invocationCallOrder[0]).toBeLessThan(
      ops.lookup.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.publish).not.toHaveBeenCalled();
    expect(ops.validate).not.toHaveBeenCalled();
    expect(ops.authenticate).not.toHaveBeenCalled();
  });

  it("publishes an absent entry only after verifying the image, then verifies production", async () => {
    const ops = operations();
    ops.lookup.mockResolvedValueOnce("absent").mockResolvedValueOnce("absent");
    await expect(publishAndVerify(ops)).resolves.toBe("published");
    expect(ops.verifyArtifact.mock.invocationCallOrder[0]).toBeLessThan(
      ops.publish.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.lookup.mock.invocationCallOrder[1]).toBeGreaterThan(
      ops.publish.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.lookup.mock.invocationCallOrder[0]).toBeLessThan(
      ops.validate.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.validate.mock.invocationCallOrder[0]).toBeLessThan(
      ops.authenticate.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.authenticate.mock.invocationCallOrder[0]).toBeLessThan(
      ops.publish.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ops.publish).toHaveBeenCalledTimes(1);
    expect(ops.sleep).toHaveBeenCalledWith(5_000);
  });

  it("does not publish if image verification, lookup, or conflict checking fails", async () => {
    for (const failure of ["image", "Registry conflict", "Registry HTTP 500"]) {
      const ops = operations();
      if (failure === "image")
        ops.verifyArtifact.mockRejectedValue(new Error(failure));
      else ops.lookup.mockRejectedValue(new Error(failure));
      await expect(publishAndVerify(ops)).rejects.toThrow(failure);
      expect(ops.publish).not.toHaveBeenCalled();
      expect(ops.authenticate).not.toHaveBeenCalled();
    }
  });

  it.each(["validate", "authenticate"] as const)(
    "stops without a write or reconciliation if %s fails",
    async (operation) => {
      const ops = operations();
      ops.lookup.mockResolvedValueOnce("absent");
      ops[operation].mockRejectedValue(new Error(`${operation} failed`));
      await expect(publishAndVerify(ops)).rejects.toThrow(
        `${operation} failed`,
      );
      expect(ops.publish).not.toHaveBeenCalled();
      expect(ops.lookup).toHaveBeenCalledTimes(1);
      if (operation === "validate")
        expect(ops.authenticate).not.toHaveBeenCalled();
    },
  );

  it("fails closed on a transient preflight error without authenticating", async () => {
    const ops = operations();
    ops.lookup.mockImplementation(() =>
      registryEntry(manifest, async () => reply({}, 503)),
    );
    await expect(publishAndVerify(ops)).rejects.toThrow("HTTP 503");
    expect(ops.authenticate).not.toHaveBeenCalled();
    expect(ops.publish).not.toHaveBeenCalled();
    expect(ops.sleep).not.toHaveBeenCalled();
  });

  it.each([429, 503, "network"])(
    "retries a transient %s read after publishing only once",
    async (failure) => {
      const ops = operations();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(reply(apiPayload()));
      fetcher.mockResolvedValueOnce(reply({}, 404));
      if (typeof failure === "number")
        fetcher.mockResolvedValueOnce(reply({}, failure));
      else fetcher.mockRejectedValueOnce(new Error("network unavailable"));
      ops.lookup.mockImplementation(() => registryEntry(manifest, fetcher));
      await expect(publishAndVerify(ops)).resolves.toBe("published");
      expect(ops.publish).toHaveBeenCalledTimes(1);
      expect(ops.sleep).toHaveBeenCalledExactlyOnceWith(5_000);
    },
  );

  it.each([
    { status: 401, body: {} },
    { status: 403, body: {} },
    { status: 200, body: {} },
    { status: 200, body: apiPayload(manifest, "deleted") },
    { status: 200, body: apiPayload({ ...manifest, description: "Changed" }) },
  ])(
    "never retries a permanent or conflicting read: %j",
    async ({ status, body }) => {
      const ops = operations();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply({}, 404))
        .mockResolvedValueOnce(reply(body, status));
      ops.lookup.mockImplementation(() => registryEntry(manifest, fetcher));
      await expect(publishAndVerify(ops)).rejects.toThrow();
      expect(ops.publish).toHaveBeenCalledTimes(1);
      expect(ops.sleep).not.toHaveBeenCalled();
      expect(ops.lookup).toHaveBeenCalledTimes(2);
    },
  );

  it("does not republish a deleted exact version during preflight", async () => {
    const ops = operations();
    ops.lookup.mockImplementation(() =>
      registryEntry(manifest, async () =>
        reply(apiPayload(manifest, "deleted")),
      ),
    );
    await expect(publishAndVerify(ops)).rejects.toThrow();
    expect(ops.authenticate).not.toHaveBeenCalled();
    expect(ops.publish).not.toHaveBeenCalled();
  });

  it("bounds transient read retries without repeating the publication", async () => {
    const ops = operations();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply({}, 404))
      .mockResolvedValue(reply({}, 503));
    ops.lookup.mockImplementation(() => registryEntry(manifest, fetcher));
    await expect(publishAndVerify(ops)).rejects.toThrow(
      "could not be confirmed: Registry lookup failed: HTTP 503",
    );
    expect(ops.publish).toHaveBeenCalledTimes(1);
    expect(ops.lookup).toHaveBeenCalledTimes(7);
    expect(ops.sleep).toHaveBeenCalledTimes(5);
  });

  it("recovers a lost publish response only when the public payload matches", async () => {
    const ops = operations();
    ops.lookup.mockResolvedValueOnce("absent");
    ops.publish.mockRejectedValue(new Error("connection lost"));
    await expect(publishAndVerify(ops)).resolves.toBe("published");
  });

  it("fails boundedly if publication never becomes visible", async () => {
    const ops = operations();
    ops.lookup.mockResolvedValue("absent");
    await expect(publishAndVerify(ops)).rejects.toThrow("not visible");
    expect(ops.publish).toHaveBeenCalledTimes(1);
    expect(ops.sleep).toHaveBeenCalledTimes(5);
    ops.publish.mockRejectedValue(new Error("publisher failed"));
    await expect(publishAndVerify(ops)).rejects.toThrow("publisher failed");
  });
});

describe("release workflow safety", () => {
  const expression = (value: string) => `$${`{{ ${value} }}`}`;
  it("checks the exact commit, guards immutable images, and publishes only after image verification", async () => {
    const workflow = parse(await read(".github/workflows/release.yml"));
    expect(workflow.on.pull_request).toBeUndefined();
    expect(workflow.on.push.tags).toEqual(["v*.*.*"]);
    expect(workflow.on.workflow_dispatch.inputs.push.default).toBe(false);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toBeUndefined();
    expect(workflow.jobs.image.concurrency).toEqual({
      group: `release-${expression("github.repository")}`,
      queue: "max",
      "cancel-in-progress": false,
    });
    const image = workflow.jobs.image;
    const registry = workflow.jobs.registry;
    const policy = workflow.jobs["release-policy"];
    expect(policy.permissions).toEqual({ contents: "read" });
    expect(image.needs).toBe("release-policy");
    expect(image.if).toBe(
      "(github.event_name == 'push' && github.ref_type == 'tag') || " +
        "(github.ref == 'refs/heads/main' && " +
        "(github.ref_protected || (github.event_name == 'workflow_dispatch' && !inputs.push)))",
    );
    expect(registry.needs).toBe("image");
    expect(registry.if).toBe("needs.image.outputs.stable == 'true'");
    expect(registry.permissions).toEqual({
      contents: "read",
      "id-token": "write",
    });
    expect(image.permissions["id-token"]).toBeUndefined();
    for (const job of [policy, image, registry]) {
      expect(job.steps[0].with).toMatchObject({
        ref: expression("github.sha"),
        "fetch-depth": 0,
        "persist-credentials": false,
      });
    }
    const prepare = image.steps.findIndex(
      (step: { id?: string }) => step.id === "release",
    );
    const build = image.steps.findIndex(
      (step: { id?: string }) => step.id === "build",
    );
    const verify = image.steps.findIndex(
      (step: { id?: string }) => step.id === "verify",
    );
    expect(prepare).toBeGreaterThan(-1);
    expect(image.steps[prepare].run).toBe("pnpm registry:release prepare");
    const login = image.steps.findIndex((step: { uses?: string }) =>
      step.uses?.startsWith("docker/login-action@"),
    );
    expect(prepare).toBeLessThan(login);
    expect(login).toBeLessThan(build);
    expect(build).toBeLessThan(verify);
    const lookup = image.steps.findIndex(
      (step: { id?: string }) => step.id === "main-image",
    );
    expect(lookup).toBeGreaterThan(prepare);
    expect(lookup).toBeLessThan(build);
    expect(image.steps[build].if).toBe(
      "steps.release.outputs.existing != 'true' && !steps.main-image.outputs.digest",
    );
    expect(image.env.BUILD_REVISION).toBe(
      expression("needs.release-policy.outputs.revision"),
    );
    const source = image.steps.find(
      (step: { with?: { path?: string } }) =>
        step.with?.path === "image-source",
    );
    expect(source.with.ref).toBe(expression("env.BUILD_REVISION"));
    expect(source.with["persist-credentials"]).toBe(false);
    expect(image.steps[build].with.context).toBe(
      expression("env.BUILD_REVISION == github.sha && '.' || 'image-source'"),
    );
    expect(image.steps[build].with).toMatchObject({
      sbom: true,
      provenance: "mode=max",
      tags: expression(
        "steps.release.outputs.exact-tag || steps.main-image.outputs.build-tag || steps.meta.outputs.tags",
      ),
    });
    expect(image.steps.at(-1).run).toBe("pnpm registry:release repair-tags");
    expect(image.steps.at(-1).env.IMAGE_DIGEST).toBe(
      expression("steps.verify.outputs.digest"),
    );
    expect(image.steps[verify].run).toBe("pnpm registry:release verify-image");
    expect(image.outputs.digest).toBe(
      expression("steps.verify.outputs.digest"),
    );
    const publish = registry.steps.find(
      (step: { run?: string }) => step.run === "pnpm registry:release publish",
    );
    expect(publish.env.IMAGE_DIGEST).toBe(
      expression("needs.image.outputs.digest"),
    );
    const cleanup = registry.steps.at(-1);
    expect(cleanup.if).toBe("always()");
    expect(cleanup.run).toBe('rm -f "$HOME/.config/mcp-publisher/token.json"');
  });

  it("promotes only the still-current main digest after building, then verifies GHCR latest", async () => {
    const { jobs } = parse(await read(".github/workflows/release.yml"));
    const steps = jobs.image.steps;
    const meta = steps.find((step: { id?: string }) => step.id === "meta");
    const build = steps.find((step: { id?: string }) => step.id === "build");
    const publish = steps.find(
      (step: { id?: string }) => step.id === "main-latest",
    );
    expect(meta.with.tags).toContain(
      `type=raw,value=sha-${expression("env.BUILD_REVISION")}`,
    );
    expect(meta.env.DOCKER_METADATA_ANNOTATIONS_LEVELS).toBe("index");
    expect(build.with.annotations).toBe(
      expression("steps.meta.outputs.annotations"),
    );
    for (const fields of [meta.with.labels, meta.with.annotations]) {
      expect(
        fields.match(/^.*org\.opencontainers\.image\.version=.*$/gm),
      ).toEqual([
        expression(
          "github.ref == 'refs/heads/main' && 'org.opencontainers.image.version=latest' || ''",
        ),
      ]);
      expect(fields).toContain(
        `org.opencontainers.image.revision=${expression("env.BUILD_REVISION")}`,
      );
    }
    expect(meta.with.tags).not.toContain("latest");
    expect(meta.with.flavor.trim()).toBe("latest=false");
    expect(steps.indexOf(publish)).toBeGreaterThan(steps.indexOf(build));
    expect(publish.if).toBe(
      "github.ref == 'refs/heads/main' && (github.event_name == 'push' || inputs.push)",
    );
    expect(publish.env).toEqual({
      IMAGE: `ghcr.io/${expression("github.repository")}`,
      IMAGE_DIGEST: expression(
        "steps.main-image.outputs.digest || steps.build.outputs.digest",
      ),
      REUSED_DIGEST: expression("steps.main-image.outputs.digest"),
      GHCR_READ_TOKEN: expression("secrets.GITHUB_TOKEN"),
    });
    expect(meta.with.annotations).toContain(
      expression(
        "github.ref == 'refs/heads/main' && format('io.github.actions.run.number={0}', github.run_number) || ''",
      ),
    );
    const tmp = await mkdtemp(join(tmpdir(), "trello-main-alias-"));
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        {
          cwd: tmp,
          encoding: "utf8",
          stdio: "pipe",
        },
      ).trim();
    const index = '{"schemaVersion":2,"manifests":[]}';
    const digest = `sha256:${createHash("sha256").update(index).digest("hex")}`;
    const log = join(tmp, "calls");
    const output = join(tmp, "output");
    let currentDispatchHead = "";
    const run = (
      sha: string,
      content = index,
      order = "promote",
      hubStatus = "unexpected-call",
    ) =>
      execFileSync("bash", ["-c", publish.run], {
        cwd: tmp,
        encoding: "utf8",
        stdio: "pipe",
        env: {
          PATH: `${tmp}:${process.env.PATH}`,
          GITHUB_SHA: currentDispatchHead,
          BUILD_REVISION: sha,
          GITHUB_OUTPUT: output,
          GHCR_READ_TOKEN: "unit-test",
          IMAGE: imageName,
          IMAGE_DIGEST: digest,
          INDEX: content,
          ORDER: order,
          HUB_STATUS: hubStatus,
          LOG: log,
        },
      });
    try {
      git("init", "--initial-branch=main");
      git("remote", "add", "origin", tmp);
      git("commit", "--allow-empty", "-m", "main build starts");
      const initial = git("rev-parse", "HEAD");
      // The dispatch can start on a later main commit than its requested image.
      git("commit", "--allow-empty", "-m", "main advances");
      const current = git("rev-parse", "HEAD");
      currentDispatchHead = current;
      await writeFile(log, "");
      await writeFile(
        join(tmp, "docker"),
        `#!/bin/sh
echo "$*" >> "$LOG"
case "$3" in
  create) exit 0 ;;
  inspect) printf '%s' "$INDEX" ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      );
      await writeFile(output, "");
      await writeFile(
        join(tmp, "node"),
        `#!/bin/sh
case "$*" in
  "--import tsx scripts/ghcr-main-order.ts") echo "$ORDER" ;;
  "--import tsx scripts/ghcr-main-order.ts dockerhub-status")
    [ -z "$GHCR_READ_TOKEN" ] || exit 1
    [ "$HUB_STATUS" != unexpected-call ] && [ "$HUB_STATUS" != read-error ] || exit 1
    echo "$HUB_STATUS" ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      );
      expect(run(initial)).toContain("Skipped GHCR latest");
      expect(run(current, index, "superseded")).toContain("newer workflow run");
      expect(await readFile(output, "utf8")).toBe("");
      expect(await readFile(log, "utf8")).toBe("");
      run(current);
      expect(await readFile(output, "utf8")).toBe(`digest=${digest}\n`);
      expect((await readFile(log, "utf8")).trim().split("\n")).toEqual([
        `buildx imagetools create --tag ${imageName}:latest ${imageName}@${digest}`,
        `buildx imagetools inspect --raw ${imageName}:latest`,
      ]);
      await writeFile(log, "");
      await writeFile(output, "");
      run(current, index, "current", "complete");
      expect((await readFile(log, "utf8")).trim()).toBe(
        `buildx imagetools inspect --raw ${imageName}:latest`,
      );
      expect(await readFile(output, "utf8")).toBe("");
      for (const status of ["read-error", "unknown"]) {
        expect(() => run(current, index, "current", status)).toThrow();
        expect(await readFile(output, "utf8")).toBe("");
      }
      run(current, index, "current", "needs-copy");
      expect(await readFile(output, "utf8")).toBe(`digest=${digest}\n`);
      expect(() => run(current, "different index")).toThrow(
        /GHCR latest differs/,
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("hands only a promoted main digest to the Hub writer under the GHCR writer lock", async () => {
    const release = parse(await read(".github/workflows/release.yml")).jobs;
    const hub = parse(await read(".github/workflows/dockerhub.yml"));
    const caller = release.dockerhub;
    expect(release.image.outputs["main-digest"]).toBe(
      expression("steps.main-latest.outputs.digest"),
    );
    expect(caller.if).toContain(
      "github.ref == 'refs/heads/main' && needs.image.outputs.main-digest != ''",
    );
    expect(caller.with["main-latest"]).toBe(
      expression("github.ref == 'refs/heads/main'"),
    );
    expect(hub.on.workflow_dispatch.inputs["main-latest"]).toBeUndefined();
    expect(hub.jobs.preview.if).toContain("!inputs.main-latest");
    const writer = hub.jobs.latest;
    expect(writer.concurrency).toEqual(release.image.concurrency);
    expect(writer.environment).toBe("dockerhub");
    expect(writer.if).toContain(
      "inputs.main-latest && github.repository == 'enthouan/trello-mcp'",
    );
    expect(writer.if).toContain("github.ref == 'refs/heads/main'");
    expect(writer.steps).toContainEqual(
      expect.objectContaining({
        run: "node --import tsx scripts/dockerhub-main.ts",
        env: expect.objectContaining({
          DOCKERHUB_TOKEN: expression("secrets.DOCKERHUB_TOKEN"),
        }),
      }),
    );
  });

  it("runs the actual read-only policy against fresh main, older main, and an unmerged commit", async () => {
    const workflow = parse(await read(".github/workflows/release.yml"));
    const gate = workflow.jobs["release-policy"].steps[1];
    expect(gate.if).toBe("startsWith(github.ref, 'refs/tags/')");
    const directory = await mkdtemp(join(tmpdir(), "trello-registry-policy-"));
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: directory, encoding: "utf8", stdio: "pipe", timeout: 10_000 },
      ).trim();
    try {
      git("init", "--initial-branch=main");
      git("config", "user.name", "Registry Test");
      git("config", "user.email", "registry-test@example.invalid");
      git("commit", "--allow-empty", "-m", "Initial main commit");
      const older = git("rev-parse", "HEAD");
      git("switch", "-c", "unmerged");
      git("commit", "--allow-empty", "-m", "Unmerged commit");
      const unmerged = git("rev-parse", "HEAD");
      git("switch", "main");
      git("commit", "--allow-empty", "-m", "Current main commit");
      const current = git("rev-parse", "HEAD");
      git("remote", "add", "origin", directory);
      git("update-ref", "refs/remotes/origin/main", older);
      let number = 0;
      const runGate = (sha: string, annotated = true, eventSha = sha) => {
        const tag = `v9.8.${number++}`;
        git(
          "-c",
          "tag.gpgSign=false",
          "tag",
          ...(annotated ? ["-a", "-m", "Fixture"] : []),
          tag,
          sha,
        );
        return execFileSync("bash", ["-c", gate.run], {
          cwd: directory,
          env: {
            ...process.env,
            GITHUB_SHA: eventSha,
            GITHUB_REF: `refs/tags/${tag}`,
          },
          stdio: "pipe",
          timeout: 10_000,
        });
      };
      expect(() => runGate(current)).not.toThrow();
      expect(git("rev-parse", "origin/main")).toBe(current);
      expect(() => runGate(older)).not.toThrow();
      expect(() => runGate(unmerged)).toThrow("already on protected main");
      expect(() => runGate(current, false)).toThrow("annotated tag objects");
      expect(() => runGate(older, true, current)).toThrow(
        "event commit must agree",
      );
      const remoteTags = parseReleaseTags(git("ls-remote", "--tags", "origin"));
      expect(remoteTags.get("v9.8.0")).toBe(current);
      expect(remoteTags.get("v9.8.1")).toBe(older);
      expect(remoteTags.has("v9.8.3")).toBe(false);

      const target = workflow.jobs["release-policy"].steps.find(
        (step: { id?: string }) => step.id === "target",
      );
      const output = join(directory, "outputs");
      const resolve = async (
        requested: string,
        overrides: NodeJS.ProcessEnv = {},
      ) => {
        await writeFile(output, "");
        execFileSync("bash", ["-c", target.run], {
          cwd: directory,
          stdio: "pipe",
          env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            GITHUB_SHA: current,
            GITHUB_EVENT_NAME: "workflow_dispatch",
            GITHUB_REF: "refs/heads/main",
            GITHUB_REF_PROTECTED: "true",
            GITHUB_REPOSITORY: repository,
            PUBLISH: "true",
            TARGET_SHA: requested,
            ...overrides,
          },
        });
        return (await readFile(output, "utf8")).trim();
      };
      expect(await resolve(older)).toBe(`revision=${older}`);
      const push = { GITHUB_EVENT_NAME: "push", PUBLISH: "" };
      expect(await resolve("", push)).toBe(`revision=${current}`);
      expect(await resolve("")).toBe(`revision=${current}`);
      for (const protection of ["false", undefined]) {
        const unprotected = { GITHUB_REF_PROTECTED: protection };
        for (const [requested, overrides] of [
          ["", push],
          ["", {}],
          [older, {}],
        ] as const) {
          await expect(
            resolve(requested, { ...overrides, ...unprotected }),
          ).rejects.toThrow("Publishing from main requires branch protection");
          expect(await readFile(output, "utf8")).toBe("");
        }
        expect(await resolve("", { ...unprotected, PUBLISH: "false" })).toBe(
          `revision=${current}`,
        );
        expect(
          await resolve("", {
            ...unprotected,
            ...push,
            GITHUB_REF: "refs/tags/v9.8.0",
          }),
        ).toBe(`revision=${current}`);
      }
      await expect(resolve(unmerged)).rejects.toThrow();
      git("merge", "--no-ff", "unmerged", "-m", "Merge side history");
      // The side commit is reachable now, but was never the mainline revision.
      await expect(resolve(unmerged)).rejects.toThrow();
      await expect(resolve("main")).rejects.toThrow();
      for (const overrides of [
        { GITHUB_REF: "refs/tags/v1.0.0" },
        { GITHUB_REF: "refs/heads/topic" },
        { GITHUB_REPOSITORY: "fork/trello-mcp" },
        { PUBLISH: "false" },
        { GITHUB_EVENT_NAME: "push" },
      ])
        await expect(resolve(older, overrides)).rejects.toThrow();
      expect(await readFile(output, "utf8")).toBe("");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

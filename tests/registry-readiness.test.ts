import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const REPOSITORY_REVISION = "d7c22c78223b60ccabe269ae3af2415957fed861";
async function compatibilityGuide(): Promise<string> {
  return readFile(
    new URL("../docs/mcp-client-compatibility.md", import.meta.url),
    "utf8",
  );
}

function section(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(
      `Could not find readiness section from ${start} to ${end}.`,
    );
  }
  return source.slice(startIndex + start.length, endIndex);
}

function normalizeWhitespace(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

describe("Docker MCP Toolkit guidance", () => {
  it("explains Gateway transport and discovery limits in the client guide", async () => {
    const gateway = normalizeWhitespace(
      section(
        await compatibilityGuide(),
        "### Docker MCP Toolkit/Gateway",
        "## Check the connection safely",
      ),
    );
    for (const marker of [
      "Gateway-managed stdio process",
      "secret mappings and tool allowlist",
      "Use MCP discovery to check stdio",
      "endpoints apply only to HTTP",
    ]) {
      expect(gateway).toContain(marker);
    }
  });
});

describe("image trust documentation", () => {
  it("distinguishes metadata integrity from publisher authentication", async () => {
    const guide = await readFile(
      new URL("../docs/mcp-registry.md", import.meta.url),
      "utf8",
    );
    const text = normalizeWhitespace(guide);
    for (const marker of [
      "The official Registry does not rebuild or sign the image",
      "Registry OIDC login is not container signing",
      "not cryptographic publisher authentication",
      "A populated SBOM is not exhaustive",
      "not a clean vulnerability scan",
      "not the truth of every provenance field or a SLSA level",
      "defer maintainer-controlled GHCR signing",
      "does not make images byte-for-byte reproducible",
    ])
      expect(text).toContain(marker);
    expect(guide).toContain("issues/225");
    expect(guide).toContain("actions/runs/37866552644");
  });

  it("links a credential-independent operator command separately from release verification", async () => {
    const guide = await readFile(
      new URL("../docs/mcp-registry.md", import.meta.url),
      "utf8",
    );
    const text = normalizeWhitespace(guide);
    expect(text).toContain(
      "registry:release verify` checks Registry metadata, not image signatures",
    );
    expect(text).toContain(
      "`registry:release verify-image` remains release-event-gated",
    );
    expect(text).toContain("no Docker daemon, login, Trello credentials");
    expect(text).toContain("network/authentication errors also fail");
    const examples = guide.match(/```[\s\S]*?```/g)?.join("\n") ?? "";
    expect(examples).toContain("corepack pnpm image:verify");
    expect(examples).toContain(`--revision ${REPOSITORY_REVISION}`);
    expect(examples).toContain(
      "--digest sha256:198f6758ea06fb786622a5335ad68d6a618adf3e20d1dda1094754d4a02b48a6",
    );
    expect(examples).not.toMatch(
      /verify-signatures=false|GITHUB_EVENT_NAME=|cosign sign/,
    );
    for (const path of ["README.md", "SECURITY.md", "CONTRIBUTING.md"]) {
      const source = await readFile(
        new URL(`../${path}`, import.meta.url),
        "utf8",
      );
      expect(source).toContain(
        "docs/mcp-registry.md#image-trust-and-verification",
      );
    }
  });
});

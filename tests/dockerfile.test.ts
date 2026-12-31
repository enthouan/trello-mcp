import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const dockerfileUrl = new URL("../Dockerfile", import.meta.url);

describe("Dockerfile", () => {
  it("copies pnpm configuration and dependency patches before the frozen install", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8");

    expect(dockerfile).toMatch(
      /COPY patches \.\/patches\nCOPY package\.json pnpm-lock\.yaml\* pnpm-workspace\.yaml \.\/\nRUN if \[ -f pnpm-lock\.yaml \]; then pnpm install --frozen-lockfile;/,
    );
  });

  it("keeps production dependency pruning non-interactive", async () => {
    const dockerfile = await readFile(dockerfileUrl, "utf8");

    expect(dockerfile).toContain("RUN CI=true pnpm prune --prod");
    expect(dockerfile).not.toContain("RUN pnpm prune --prod");
  });
});

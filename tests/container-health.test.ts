import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parse } from "yaml";
import { checkContainerHealth } from "../src/healthcheck.js";

const read = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

async function serveHealth(host: string, handler: RequestListener) {
  const server = createServer(handler).listen(0, host);
  await once(server, "listening");
  onTestFinished(() => server[Symbol.asyncDispose]());
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("No TCP port");
  return String(address.port);
}

describe("image-defined container health", () => {
  it("runs the stdio probe without server credentials or an HTTP listener", () => {
    const probe = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/healthcheck.ts"],
      {
        cwd: new URL("../", import.meta.url),
        env: { TRANSPORT: "stdio", HOST: "unreachable.invalid" },
        encoding: "utf8",
        timeout: 5_000,
      },
    );
    expect(probe.status, probe.stderr).toBe(0);
  });

  it.each([
    [undefined, "127.0.0.1"],
    ["0.0.0.0", "127.0.0.1"],
    ["::", "::1"],
    ["[::1]", "::1"],
  ])(
    "probes /healthz on the configured HTTP port for HOST=%s",
    async (host, loopback) => {
      const path = vi.fn();
      const port = await serveHealth(loopback, (req, res) => {
        path(req.url);
        res.end("ok");
      });
      await expect(
        checkContainerHealth({ HOST: host, PORT: port }),
      ).resolves.toBe(true);
      expect(path).toHaveBeenCalledExactlyOnceWith("/healthz");
    },
  );

  it.each(["unavailable", "unhealthy"])(
    "fails HTTP health when %s",
    async (failure) => {
      const port = await serveHealth("127.0.0.1", (req, res) => {
        if (failure === "unavailable") req.destroy();
        else res.writeHead(503).end();
      });
      await expect(checkContainerHealth({ PORT: port })).resolves.toBe(false);
    },
  );

  it("keeps the image health behavior in both Compose deployments and the stdio smoke", async () => {
    expect(await read("Dockerfile")).toMatch(
      /^HEALTHCHECK .* CMD \["node", "dist\/healthcheck.js"\]$/m,
    );
    for (const path of ["docker-compose.yml", "docker-compose.local.yml"]) {
      const compose = parse(await read(path));
      const service = compose.services["trello-mcp"];
      expect(service.healthcheck).toBeUndefined();
      expect(service.environment).toEqual(
        expect.arrayContaining([
          "HOST=0.0.0.0",
          `MCP_AUTH_TOKEN=\${MCP_AUTH_TOKEN:-}`,
          `MCP_ALLOWED_ORIGINS=\${MCP_ALLOWED_ORIGINS:-}`,
          `ALLOW_UNAUTHENTICATED_EXPOSURE=\${ALLOW_UNAUTHENTICATED_EXPOSURE:-false}`,
        ]),
      );
      expect(service.ports).toEqual([
        `\${TRELLO_MCP_HOST_BIND_IP:-127.0.0.1}:\${TRELLO_MCP_HOST_PORT:-3000}:3000`,
      ]);
    }
    expect(await read("scripts/lib/release-discovery.ts")).not.toContain(
      "--no-healthcheck",
    );
  });
});

import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleHealth, rejectNonMcpPath, writeJson } from "../src/health.js";
import {
  authorizeHttpMcpRequest,
  extractBearerToken,
  timingSafeStringEqual,
} from "../src/http-auth.js";

type TestAuthConfig = Parameters<typeof authorizeHttpMcpRequest>[0];

const servers: ReturnType<typeof createServer>[] = [];

async function closeServers(): Promise<void> {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
}

async function startAuthServer(config: Partial<TestAuthConfig>): Promise<{
  bodyReadCount: () => number;
  url: string;
}> {
  let bodyReads = 0;
  const server = createServer(async (req, res) => {
    if (
      handleHealth(req, res, { ready: true, config: { TRANSPORT: "http" } })
    ) {
      return;
    }
    if (rejectNonMcpPath(req, res)) {
      return;
    }
    if (
      !authorizeHttpMcpRequest({ MCP_ALLOWED_ORIGINS: [], ...config }, req, res)
    ) {
      return;
    }

    for await (const chunk of req) {
      if (chunk !== undefined) {
        bodyReads += 1;
      }
    }
    writeJson(res, 200, { ok: true });
  });

  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;

  return {
    bodyReadCount: () => bodyReads,
    url: `http://127.0.0.1:${address.port}`,
  };
}

async function postWithExplicitHost(
  url: string,
  host: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  const endpoint = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      endpoint,
      {
        method: "POST",
        headers: { Host: host, "content-type": "application/json", ...headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    request.on("error", reject);
    request.end("{}");
  });
}

afterEach(async () => {
  await closeServers();
});

describe("HTTP MCP bearer auth", () => {
  it("allows HTTP MCP requests when MCP_AUTH_TOKEN is unset", async () => {
    const server = await startAuthServer({});

    const response = await fetch(`${server.url}/mcp`, {
      method: "POST",
      body: "{}",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(server.bodyReadCount()).toBeGreaterThan(0);
  });

  it("allows HTTP MCP requests when the bearer token matches", async () => {
    const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });

    const response = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer shared-secret" },
      body: "{}",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("rejects missing authorization before reading the body", async () => {
    const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });

    const response = await fetch(`${server.url}/mcp`, {
      method: "POST",
      body: JSON.stringify({ method: "initialize" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
    expect(server.bodyReadCount()).toBe(0);
  });

  it.each([
    ["wrong scheme", "Basic shared-secret"],
    ["wrong token", "Bearer other-secret"],
  ])("rejects %s", async (_name, authorization) => {
    const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });

    const response = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { Authorization: authorization },
      body: "{}",
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("leaves health and readiness endpoints unauthenticated", async () => {
    const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });

    const health = await fetch(`${server.url}/healthz`);
    const ready = await fetch(`${server.url}/readyz`);

    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: "ok" });
    expect(ready.status).toBe(200);
    await expect(ready.json()).resolves.toEqual({
      status: "ready",
      transport: "http",
    });
  });

  it("rejects non-MCP paths before authentication or body parsing", async () => {
    const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });

    const response = await fetch(`${server.url}/anything`, {
      method: "POST",
      body: JSON.stringify({ method: "initialize" }),
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "not found" });
    expect(server.bodyReadCount()).toBe(0);
  });

  it.each([
    "evil.example",
    "127.1",
    "2130706433",
    "0x7f000001",
    "127.0.0.1:70000",
    "127.0.0.1/evil",
  ])(
    "rejects unsafe Host authority %s before reading the body",
    async (host) => {
      const server = await startAuthServer({ MCP_AUTH_TOKEN: "shared-secret" });
      const response = await postWithExplicitHost(`${server.url}/mcp`, host);
      expect(response.status).toBe(403);
      expect(JSON.parse(response.text)).toEqual({ error: "forbidden host" });
      expect(server.bodyReadCount()).toBe(0);
    },
  );

  it("allows an exact configured proxy Host without trusting forwarded headers", async () => {
    const server = await startAuthServer({
      MCP_AUTH_TOKEN: "shared-secret",
      MCP_ALLOWED_HOSTS: ["proxy.example"],
    });
    const response = await postWithExplicitHost(
      `${server.url}/mcp`,
      "proxy.example",
      {
        Authorization: "Bearer shared-secret",
        "X-Forwarded-Host": "ignored.example",
      },
    );
    expect(response.status).toBe(200);
  });

  it("routes MCP requests with query parameters to the MCP handler", async () => {
    const server = await startAuthServer({});

    const response = await fetch(`${server.url}/mcp?client=test`, {
      method: "POST",
      body: "{}",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(server.bodyReadCount()).toBeGreaterThan(0);
  });

  it.each(["//other-host/mcp", "http://other-host/mcp", "http://["])(
    "rejects non-origin-form request target %s without parsing it",
    (url) => {
      const end = vi.fn();
      const writeHead = vi.fn();
      const response = {
        end,
        writeHead,
      } as unknown as ServerResponse;

      expect(rejectNonMcpPath({ url } as IncomingMessage, response)).toBe(true);
      expect(writeHead).toHaveBeenCalledWith(404, {
        "content-type": "application/json",
      });
      expect(end).toHaveBeenCalledWith('{"error":"not found"}');
    },
  );
});

describe("HTTP MCP browser origins", () => {
  const extension = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const allowedOrigins = ["https://client.example:8443", extension];
  it.each([
    "http://localhost:6274",
    "https://127.1.2.3",
    "http://[::1]:3000",
    "https://client.example:8443",
    extension,
  ])("allows %s", async (origin) => {
    const server = await startAuthServer({
      MCP_ALLOWED_ORIGINS: allowedOrigins,
    });
    const response = await fetch(`${server.url}/mcp`, { headers: { origin } });
    expect(response.status).toBe(200);
  });

  it.each([
    "https://client.example",
    "http://client.example:8443",
    "https://localhost.example",
    "http://localhost:80/private",
    "http://outside.example@localhost",
    "http://localhost, https://client.example:8443",
    "file://localhost",
    "chrome-extension://localhost",
    "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba",
    "null",
    "",
  ])("rejects %j before reading the body", async (origin) => {
    const server = await startAuthServer({
      MCP_ALLOWED_ORIGINS: allowedOrigins,
    });
    const response = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { origin },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(server.bodyReadCount()).toBe(0);
  });
});

describe("bearer token helpers", () => {
  it.each([
    ["Bearer shared-secret", "shared-secret"],
    ["bearer shared-secret", "shared-secret"],
    ["Bearer    shared-secret", "shared-secret"],
    ["Bearer", undefined],
    ["Bearer shared secret", undefined],
    ["Basic shared-secret", undefined],
    [undefined, undefined],
  ])("extracts bearer token from %s", (authorization, expected) => {
    expect(extractBearerToken(authorization)).toBe(expected);
  });

  it("uses digest-based constant-size comparison", () => {
    expect(timingSafeStringEqual("shared-secret", "shared-secret")).toBe(true);
    expect(timingSafeStringEqual("shared-secret", "other-secret")).toBe(false);
    expect(timingSafeStringEqual("", "shared-secret")).toBe(false);
  });
});

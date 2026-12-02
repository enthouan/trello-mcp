import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, vi } from "vitest";

const args = ["--import", "tsx", "src/index.ts"];
const credentials = {
  TRELLO_API_KEY: "fixture-key",
  TRELLO_TOKEN: "fixture-token",
};
const clientInfo = { name: "transport-test", version: "1.0.0" };

async function reservePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP port");
  return { server, port: String(address.port) };
}

it("reports how to fix a tokenless non-loopback bind at startup", () => {
  const result = spawnSync(process.execPath, args, {
    env: { ...credentials, HOST: "192.0.2.1" },
    encoding: "utf8",
    timeout: 15000,
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("MCP_AUTH_TOKEN");
  expect(result.stdout).toContain("HOST=127.0.0.1");
  expect(result.stdout).toContain("ALLOW_UNAUTHENTICATED_EXPOSURE=true");
}, 20000);

it("serves the configured IPv6 bind and preserves an authenticated session across rejected requests", async () => {
  // Occupy the IPv4 port so ignoring HOST and listening on all interfaces fails.
  const { server, port } = await reservePort();
  const origin = "https://console.example";
  const token = "fixture-http-token";
  const authorization = `Bearer ${token}`;
  const endpoint = new URL(`http://[::1]:${port}/mcp`);
  const child = spawn(process.execPath, args, {
    env: {
      ...credentials,
      HOST: "::1",
      PORT: port,
      MCP_AUTH_TOKEN: token,
      MCP_ALLOWED_ORIGINS: origin,
      ALLOW_UNAUTHENTICATED_EXPOSURE: "true",
    },
    stdio: "ignore",
  });
  const exited = once(child, "exit");
  const client = new Client(clientInfo);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { authorization, origin } },
  });

  try {
    await vi.waitFor(
      async () => {
        expect((await fetch(new URL("/readyz", endpoint))).status).toBe(200);
      },
      { timeout: 15000 },
    );
    await client.connect(transport);
    const sessionId = transport.sessionId;
    if (!sessionId) throw new Error("Server did not issue an MCP session ID");

    for (const method of ["POST", "GET", "DELETE"]) {
      const response = await fetch(endpoint, {
        method,
        headers: {
          "mcp-session-id": sessionId,
          authorization,
          origin: "https://other.example",
        },
      });
      expect(response.status).toBe(403);
    }
    const unauthorized = await fetch(endpoint, {
      method: "DELETE",
      headers: { "mcp-session-id": sessionId, origin },
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toBe("Bearer");

    const { tools } = await client.listTools();
    expect(tools.some(({ name }) => name === "auth_whoami")).toBe(true);
    expect(transport.sessionId).toBe(sessionId);
    await transport.terminateSession();
    const ended = await fetch(endpoint, {
      method: "DELETE",
      headers: { "mcp-session-id": sessionId, authorization },
    });
    expect(ended.status).toBe(404);
  } finally {
    await client.close();
    child.kill();
    await exited;
    await server[Symbol.asyncDispose]();
  }
}, 30000);

it("initializes stdio without a bearer token or an available HTTP port", async () => {
  const { server, port } = await reservePort();
  const client = new Client(clientInfo);
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args,
        env: {
          ...credentials,
          TRANSPORT: "stdio",
          HOST: "0.0.0.0",
          PORT: port,
          LOG_LEVEL: "silent",
        },
      }),
    );
    expect(client.getServerVersion()?.name).toBe("trello-mcp");
  } finally {
    await client.close();
    await server[Symbol.asyncDispose]();
  }
}, 20000);

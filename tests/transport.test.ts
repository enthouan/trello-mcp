import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { allTools } from "../src/trello/tools.js";

const args = ["--import", "tsx", "src/index.ts"];
const mockArgs = ["--import", "./tests/fixtures/transport-fetch.mjs", ...args];
const credentials = {
  TRELLO_API_KEY: "fixture-key",
  TRELLO_TOKEN: "fixture-token",
};
const clientInfo = { name: "transport-test", version: "1.0.0" };
const cardId = "64b000000000000000000001";
const enabled = "board_lists,list_cards,card_get";
const enabledNames = ["board_lists", "card_get", "list_cards"];

function upstreamCounter() {
  const dir = mkdtempSync(join(tmpdir(), "trello-mcp-transport-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "calls");
  writeFileSync(path, "");
  return { path, count: () => statSync(path).size };
}

async function openStdio(env: Record<string, string> = {}) {
  const upstream = upstreamCounter();
  const client = new Client(clientInfo);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: mockArgs,
    env: {
      ...credentials,
      TRANSPORT: "stdio",
      LOG_LEVEL: "debug",
      FIXTURE_FETCH_COUNT: upstream.path,
      ...env,
    },
    stderr: "pipe",
  });
  let logs = "";
  transport.stderr?.on("data", (chunk) => {
    logs += chunk;
  });
  const protocolErrors: Error[] = [];
  client.onerror = (error) => protocolErrors.push(error);
  onTestFinished(async () => {
    await client.close();
    expect(protocolErrors).toEqual([]);
    for (const secret of Object.values(credentials)) {
      expect(logs).not.toContain(secret);
    }
  });
  await client.connect(transport);
  return { client, upstream, logs: () => logs };
}

async function expectSelectedCalls(client: Client) {
  const card = { id: cardId, name: "Fixture card" };
  for (const { name, args, payload } of [
    {
      name: "board_lists",
      args: { boardId: "board1" },
      payload: [{ id: "list1", name: "Fixture list" }],
    },
    { name: "list_cards", args: { listId: "list1" }, payload: [card] },
    { name: "card_get", args: { cardId }, payload: card },
  ]) {
    const call = { name, arguments: args };
    const result = await client.callTool(call);
    expect(result).toEqual({
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    });
  }
}

async function expectExcluded(
  client: Client,
  name: string,
  args: Record<string, string>,
) {
  const result = await client.callTool({ name, arguments: args });
  expect(result).toMatchObject({
    isError: true,
    content: [
      { type: "text", text: expect.stringContaining(`Tool ${name} not found`) },
    ],
  });
}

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

it.each([
  {
    catalog: "default",
    selectors: {},
    names: allTools.map(({ name }) => name),
    excluded: "unknown_tool",
  },
  {
    catalog: "reduced",
    selectors: { TRELLO_ENABLED_TOOLS: enabled },
    names: enabledNames,
    excluded: "card_delete",
  },
])(
  "serves the $catalog catalog on the configured IPv6 bind across authenticated sessions",
  async ({ selectors, names, excluded }) => {
    // Occupy the IPv4 port so ignoring HOST and listening on all interfaces fails.
    const { server, port } = await reservePort();
    const origin = "https://console.example";
    const token = "fixture-http-token";
    const authorization = `Bearer ${token}`;
    const endpoint = new URL(`http://[::1]:${port}/mcp`);
    const upstream = upstreamCounter();
    const child = spawn(process.execPath, mockArgs, {
      env: {
        ...credentials,
        HOST: "::1",
        PORT: port,
        MCP_AUTH_TOKEN: token,
        MCP_ALLOWED_ORIGINS: origin,
        ALLOW_UNAUTHENTICATED_EXPOSURE: "true",
        ...selectors,
        FIXTURE_FETCH_COUNT: upstream.path,
      },
      stdio: "ignore",
    });
    const exited = once(child, "exit");
    const client = new Client(clientInfo);
    const second = new Client(clientInfo);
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
      const baseline = await openStdio();
      const defaults = (await baseline.client.listTools()).tools;
      expect(tools.map(({ name }) => name)).toEqual(names);
      expect(tools).toEqual(
        defaults.filter(({ name }) => names.includes(name)),
      );
      const secondTransport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: { authorization, origin } },
      });
      await second.connect(secondTransport);
      expect(secondTransport.sessionId).toBeTruthy();
      expect(secondTransport.sessionId).not.toBe(sessionId);
      expect((await second.listTools()).tools).toEqual(tools);
      await expectSelectedCalls(client);
      expect(upstream.count()).toBe(3);
      await expectExcluded(client, excluded, { cardId });
      await expectExcluded(second, excluded, { cardId });
      expect(upstream.count()).toBe(3);
      await secondTransport.terminateSession();
      expect(transport.sessionId).toBe(sessionId);
      await transport.terminateSession();
      const ended = await fetch(endpoint, {
        method: "DELETE",
        headers: { "mcp-session-id": sessionId, authorization },
      });
      expect(ended.status).toBe(404);
    } finally {
      await second.close();
      await client.close();
      child.kill();
      await exited;
      await server[Symbol.asyncDispose]();
    }
  },
  30000,
);

it("initializes stdio without a bearer token or an available HTTP port", async () => {
  const { server, port } = await reservePort();
  onTestFinished(() => server[Symbol.asyncDispose]());
  const { client } = await openStdio({ HOST: "0.0.0.0", PORT: port });
  expect(client.getServerVersion()?.name).toBe("trello-mcp");
}, 20000);

it("keeps default definitions and results when another stdio instance exposes a subset", async () => {
  const full = await openStdio();
  const subset = await openStdio({ TRELLO_ENABLED_TOOLS: enabled });
  const { tools } = await full.client.listTools();
  expect(tools.map(({ name, description }) => ({ name, description }))).toEqual(
    allTools.map(({ name, description }) => ({ name, description })),
  );
  const definitions = tools.filter(({ name }) => enabledNames.includes(name));
  expect(definitions.map(({ name }) => name)).toEqual(enabledNames);
  expect((await subset.client.listTools()).tools).toEqual(definitions);
  await expectSelectedCalls(full.client);
  await expectSelectedCalls(subset.client);
  await expectExcluded(subset.client, "auth_whoami", {});
  expect(subset.upstream.count()).toBe(3);
  expect(full.upstream.count()).toBe(3);
  expect((await subset.client.listTools()).tools).toEqual(definitions);
  expect((await full.client.listTools()).tools).toEqual(tools);
}, 20000);

it.each([
  {
    env: { TRELLO_DISABLED_TOOLS: "card_delete" },
    expected: allTools
      .map((t) => t.name)
      .filter((name) => name !== "card_delete"),
    excluded: "card_delete",
  },
  {
    env: { TRELLO_ENABLED_TOOLS: enabled, TRELLO_DISABLED_TOOLS: "card_get" },
    expected: ["board_lists", "list_cards"],
    excluded: "card_get",
  },
])(
  "enforces disabled tool $excluded during discovery and direct calls",
  async ({ env, expected, excluded }) => {
    const { client, upstream, logs } = await openStdio(env);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(
      expected,
    );
    await expectExcluded(client, excluded, { cardId });
    expect(upstream.count()).toBe(0);
    await client.close();
    expect(logs()).toContain("server started on stdio");
    expect(logs()).not.toContain("tool invocation started");
  },
  20000,
);

it("retains upload and upstream permission checks for selected tools", async () => {
  const { client, upstream } = await openStdio({
    TRELLO_ENABLED_TOOLS: "card_attachment_upload,card_get",
  });
  const upload = await client.callTool({
    name: "card_attachment_upload",
    arguments: { cardId, filePath: "fixture.txt" },
  });
  expect(upload).toMatchObject({
    isError: true,
    content: [
      { text: expect.stringContaining("TRELLO_ATTACHMENT_UPLOAD_ROOT") },
    ],
  });
  expect(upstream.count()).toBe(0);
  const denied = await client.callTool({
    name: "card_get",
    arguments: { cardId: "private-card" },
  });
  expect(denied).toMatchObject({
    isError: true,
    content: [
      {
        text: expect.stringContaining(
          "Trello denied access to card private-card",
        ),
      },
    ],
  });
  expect(upstream.count()).toBe(1);
}, 20000);

it.each(["http", "stdio"])(
  "rejects invalid selection before starting %s",
  async (transport) => {
    const { server, port } = await reservePort();
    try {
      for (const { disabled, message } of [
        {
          disabled: `card_delete,${credentials.TRELLO_TOKEN}`,
          message: "Entry 2 is unknown",
        },
        { disabled: "card_get", message: "No tools remain" },
      ]) {
        const result = spawnSync(process.execPath, args, {
          env: {
            ...credentials,
            TRANSPORT: transport,
            PORT: port,
            TRELLO_ENABLED_TOOLS: "card_get",
            TRELLO_DISABLED_TOOLS: disabled,
          },
          encoding: "utf8",
          timeout: 15000,
        });
        expect(result.status).toBe(1);
        const diagnostics = result.stdout + result.stderr;
        expect(diagnostics).toContain("invalid configuration");
        expect(diagnostics).toContain("TRELLO_DISABLED_TOOLS");
        expect(diagnostics).toContain(message);
        for (const secret of Object.values(credentials))
          expect(diagnostics).not.toContain(secret);
        if (transport === "stdio") expect(result.stdout).toBe("");
      }
    } finally {
      await server[Symbol.asyncDispose]();
    }
  },
  40000,
);

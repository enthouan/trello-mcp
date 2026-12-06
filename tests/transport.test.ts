import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inspectDiscovery } from "../scripts/lib/mcp-discovery.js";
import { allTools } from "../src/trello/tools.js";
import {
  args,
  bearer,
  credentials,
  launchServer,
  origin,
  reservePort,
} from "./fixtures/transport.js";

const cardId = "64b000000000000000000001";
const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version as string;
const inventory = allTools.map(({ name, description, inputSchema }) =>
  ToolSchema.parse({
    name,
    description,
    execution: { taskSupport: "forbidden" },
    inputSchema: z.toJSONSchema(inputSchema, {
      io: "input",
      target: "draft-7",
    }),
  }),
);
const A = "board_lists";
const B = "auth_whoami";
const selected = inventory.filter(({ name }) => name === A || name === B);
const cases = [
  { label: "default", selectors: {}, expected: inventory },
  {
    label: "allow only",
    selectors: { TRELLO_ENABLED_TOOLS: `${A},${B}` },
    expected: selected,
  },
  {
    label: "disable only",
    selectors: { TRELLO_DISABLED_TOOLS: B },
    expected: inventory.filter(({ name }) => name !== B),
  },
  {
    label: "partial overlap",
    selectors: { TRELLO_ENABLED_TOOLS: `${A},${B}`, TRELLO_DISABLED_TOOLS: B },
    expected: selected.filter(({ name }) => name === A),
  },
  {
    label: "full overlap",
    selectors: { TRELLO_ENABLED_TOOLS: A, TRELLO_DISABLED_TOOLS: A },
    expected: [],
  },
] satisfies {
  label: string;
  selectors: Record<string, string>;
  expected: typeof inventory;
}[];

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

describe.each(["stdio", "http"] as const)("%s compiled transport", (mode) => {
  it.each(cases)(
    "serves the $label catalog",
    async ({ selectors, expected }) => {
      const server = await launchServer(mode, selectors);
      const session = await server.connect();
      expect(session.client.getServerCapabilities()?.tools).toBeDefined();
      const { tools } = await inspectDiscovery(
        session.client,
        expected,
        version,
      );
      const names = tools.map(({ name }) => name);
      expect(names).toEqual(expected.map(({ name }) => name));
      expect(server.calls()).toBe(0);
      if (names.includes(B)) {
        const result = await session.client.callTool({
          name: B,
          arguments: {},
        });
        expect(result).toEqual({
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { id: "member1", username: "fixture-member" },
                null,
                2,
              ),
            },
          ],
        });
        expect(server.calls()).toBe(1);
      } else {
        await session.expectExcluded(B);
      }
      await session.expectExcluded("made_up_tool");
      if (tools.length === 0)
        await session.expectExcluded(A, { boardId: "board1" });
      if (session.http) {
        const second = await server.connect();
        expect(second.http?.sessionId).toBeTruthy();
        expect(second.http?.sessionId).not.toBe(session.http.sessionId);
        expect(
          (await inspectDiscovery(second.client, expected, version)).tools,
        ).toEqual(tools);
        await second.http?.terminateSession();
        await session.http.terminateSession();
      }
    },
    20000,
  );

  it("exits before serving invalid selectors", async () => {
    const port = await reservePort();
    for (const setting of ["TRELLO_ENABLED_TOOLS", "TRELLO_DISABLED_TOOLS"]) {
      const result = spawnSync(process.execPath, args, {
        env: {
          ...credentials,
          TRANSPORT: mode,
          PORT: port,
          [setting]: `card_get,${credentials.TRELLO_TOKEN}`,
        },
        encoding: "utf8",
        timeout: 10000,
      });
      expect(result.status).toBe(1);
      const diagnostics = result.stdout + result.stderr;
      expect(diagnostics).toContain("invalid configuration");
      expect(diagnostics).toContain(setting);
      expect(diagnostics).toContain("Entry 2 is unknown");
      for (const secret of Object.values(credentials))
        expect(diagnostics).not.toContain(secret);
      if (mode === "stdio") expect(result.stdout).toBe("");
    }
  }, 30000);
});

it("reports how to fix a tokenless non-loopback bind at startup", () => {
  const result = spawnSync(process.execPath, args, {
    env: { ...credentials, HOST: "192.0.2.1" },
    encoding: "utf8",
    timeout: 10000,
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("MCP_AUTH_TOKEN");
  expect(result.stdout).toContain("HOST=127.0.0.1");
  expect(result.stdout).toContain("ALLOW_UNAUTHENTICATED_EXPOSURE=true");
});

it("keeps bearer, origin, and session checks on an empty HTTP catalog", async () => {
  const server = await launchServer("http", {
    TRELLO_ENABLED_TOOLS: A,
    TRELLO_DISABLED_TOOLS: A,
    ALLOW_UNAUTHENTICATED_EXPOSURE: "true",
  });
  const { http } = await server.connect();
  const id = http?.sessionId;
  if (!id || !server.endpoint) throw new Error("Expected an HTTP session");
  const headers = { "mcp-session-id": id, authorization: `Bearer ${bearer}` };
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await fetch(server.endpoint, {
      method,
      headers: { ...headers, origin: "https://other.example" },
    });
    expect(response.status).toBe(403);
  }
  const unauthorized = await fetch(server.endpoint, {
    method: "DELETE",
    headers: { "mcp-session-id": id, origin },
  });
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get("www-authenticate")).toBe("Bearer");
  await http.terminateSession();
  expect(
    (await fetch(server.endpoint, { method: "DELETE", headers })).status,
  ).toBe(404);
}, 20000);

it("initializes stdio without a bearer token or an available HTTP port", async () => {
  const port = await reservePort();
  const server = await launchServer("stdio", { HOST: "0.0.0.0", PORT: port });
  expect((await server.connect()).client.getServerVersion()?.name).toBe(
    "trello-mcp",
  );
}, 20000);

it("keeps definitions and tool results local to independent instances", async () => {
  const full = await launchServer("stdio");
  const subset = await launchServer("http", {
    TRELLO_ENABLED_TOOLS: "board_lists,list_cards,card_get",
  });
  const first = await full.connect();
  const second = await subset.connect();
  const { tools } = await first.client.listTools();
  const names = ["board_lists", "card_get", "list_cards"];
  const definitions = tools.filter(({ name }) => names.includes(name));
  expect(definitions.map(({ name }) => name)).toEqual(names);
  expect((await second.client.listTools()).tools).toEqual(definitions);
  await expectSelectedCalls(first.client);
  await expectSelectedCalls(second.client);
  await second.expectExcluded(B);
  expect(subset.calls()).toBe(3);
  expect(full.calls()).toBe(3);
  expect((await first.client.listTools()).tools).toEqual(tools);
}, 20000);

it("retains upload and upstream permission checks for selected tools", async () => {
  const server = await launchServer("stdio", {
    TRELLO_ENABLED_TOOLS: "card_attachment_upload,card_get",
  });
  const { client } = await server.connect();
  const invalid = await client.callTool({ name: "card_get", arguments: {} });
  expect(invalid).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("Invalid arguments") }],
  });
  expect(server.calls()).toBe(0);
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
  expect(server.calls()).toBe(0);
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
  expect(server.calls()).toBe(1);
}, 20000);

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  expectedToolDefinitions,
  inspectDiscovery,
  validateProtocolStdout,
} from "../scripts/lib/mcp-discovery.js";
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
const inventory = expectedToolDefinitions(allTools);
const A = "board_lists";
const B = "auth_whoami";
const uploadTool = "card_attachment_upload";

function events(output: string, event: string): Record<string, unknown>[] {
  // A pipe read can end in the middle of a record. Only parse complete lines.
  return output
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line))
    .filter((record) => record.event === event);
}

function runStartup(env: NodeJS.ProcessEnv, argv = args, input?: string) {
  return spawnSync(process.execPath, argv, {
    env,
    encoding: "utf8",
    input,
    timeout: 10000,
  });
}

const pastedSelector = "pasted-selector-secret";
const initializeRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "transport-test", version: "1.0.0" },
  },
};

function expectInvalidStartup(
  env: NodeJS.ProcessEnv,
  issues: unknown[],
  submittedValues: string[] = [],
) {
  const result = runStartup(
    { ...env, FIXTURE_CHECK_NO_LISTENER: "1" },
    args,
    env.TRANSPORT === "stdio"
      ? `${JSON.stringify(initializeRequest)}\n`
      : undefined,
  );
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  const lines = result.stderr.split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toBe("");
  const record = JSON.parse(result.stderr);
  expect(record).toStrictEqual({
    timestamp: expect.any(String),
    level: "error",
    event: "configuration_error",
    issues,
    msg: "invalid configuration",
  });
  expect(z.iso.datetime().safeParse(record.timestamp).success).toBe(true);
  for (const value of [
    ...Object.values(credentials),
    bearer,
    pastedSelector,
    ...submittedValues,
  ].filter(Boolean)) {
    expect(result.stdout + result.stderr).not.toContain(value);
  }
}

const selected = inventory.filter(({ name }) =>
  [A, B, uploadTool].includes(name),
);
const cases = [
  { label: "default", selectors: {}, expected: inventory },
  {
    label: "allow only",
    selectors: { TRELLO_ENABLED_TOOLS: `${A},${B},${uploadTool}` },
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
      const server = await launchServer(mode, {
        LOG_LEVEL: "debug",
        ...selectors,
      });
      const ready = await vi.waitFor(
        () => {
          const records = events(server.stderr(), "server_ready");
          expect(records).toHaveLength(1);
          return records[0];
        },
        { timeout: 10000 },
      );
      if (mode === "stdio") expect(server.stdout()).toBe("");
      const session = await server.connect();
      expect(session.client.getServerCapabilities()?.tools).toBeDefined();
      const { tools } = await inspectDiscovery(
        session.client,
        expected,
        version,
      );
      const names = tools.map(({ name }) => name);
      expect(names).toEqual(expected.map(({ name }) => name));
      expect(ready).toMatchObject({
        timestamp: expect.any(String),
        level: names.length ? "info" : "warn",
        event: "server_ready",
        server: "trello-mcp",
        version,
        transport: mode,
        tool_count: names.length,
        tools: [...names].sort(),
      });
      expect(z.iso.datetime().safeParse(ready?.timestamp).success).toBe(true);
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
      await server.stop();
      expect(events(server.stderr(), "server_ready")).toEqual([ready]);
      // Each dispatched tool logs before it validates input or calls Trello.
      const logs = mode === "stdio" ? server.stderr() : server.stdout();
      const invocations = logs.match(/"msg":"tool invocation started"/g) ?? [];
      expect(invocations).toHaveLength(names.includes(B) ? 1 : 0);
      expect(events(server.stdout(), "server_ready")).toEqual([]);
      if (mode === "stdio")
        validateProtocolStdout(Buffer.from(server.stdout()));
    },
    20000,
  );

  const startupEnv = { TRANSPORT: mode, MCP_AUTH_TOKEN: bearer };

  describe.each(["TRELLO_ENABLED_TOOLS", "TRELLO_DISABLED_TOOLS"])(
    "%s",
    (setting) => {
      it.each([
        { value: "", position: 1, reason: "blank" },
        { value: "  ", position: 1, reason: "blank" },
        { value: "card_get,  ,board_lists", position: 2, reason: "blank" },
        { value: `card_get,${pastedSelector}`, position: 2, reason: "unknown" },
      ])(
        "reports invalid entry %# as $reason at position $position",
        ({ value, position, reason }) => {
          expectInvalidStartup(
            { ...credentials, ...startupEnv, [setting]: value },
            [{ setting, position, reason }],
            [value],
          );
        },
      );
    },
  );
  it("reports all invalid entries across both selectors", () => {
    const selectors = {
      TRELLO_ENABLED_TOOLS: `${credentials.TRELLO_TOKEN},board_lists,`,
      TRELLO_DISABLED_TOOLS: `,${pastedSelector}`,
    };
    expectInvalidStartup(
      { ...credentials, ...startupEnv, ...selectors },
      [
        { setting: "TRELLO_ENABLED_TOOLS", position: 1, reason: "unknown" },
        { setting: "TRELLO_ENABLED_TOOLS", position: 3, reason: "blank" },
        { setting: "TRELLO_DISABLED_TOOLS", position: 1, reason: "blank" },
        { setting: "TRELLO_DISABLED_TOOLS", position: 2, reason: "unknown" },
      ],
      Object.values(selectors),
    );
  });

  it("reports a missing required credential", () => {
    expectInvalidStartup(
      { ...startupEnv, TRELLO_TOKEN: credentials.TRELLO_TOKEN },
      [{ setting: "TRELLO_API_KEY", reason: "missing" }],
    );
  });

  it("reports invalid configuration even at LOG_LEVEL=silent", () => {
    const port = "fixture-invalid-port";
    expectInvalidStartup(
      { ...credentials, ...startupEnv, LOG_LEVEL: "silent", PORT: port },
      [{ setting: "PORT", reason: "invalid" }],
      [port],
    );
  });

  it("reports an invalid LOG_LEVEL with the fallback logger", () => {
    const level = "fixture-invalid-logging";
    expectInvalidStartup(
      { ...credentials, ...startupEnv, LOG_LEVEL: level },
      [{ setting: "LOG_LEVEL", reason: "invalid" }],
      [level],
    );
  });
});

it("reports an invalid TRANSPORT before selecting a transport", () => {
  const transport = "fixture-invalid-transport";
  expectInvalidStartup(
    { ...credentials, MCP_AUTH_TOKEN: bearer, TRANSPORT: transport },
    [{ setting: "TRANSPORT", reason: "invalid" }],
    [transport],
  );
});

it("reports how to fix a tokenless non-loopback bind at startup", () => {
  const host = "192.0.2.1";
  expectInvalidStartup(
    { ...credentials, HOST: host },
    [
      {
        setting: "MCP_AUTH_TOKEN",
        reason: "invalid",
        message: expect.stringMatching(
          /MCP_AUTH_TOKEN.*HOST=127\.0\.0\.1.*ALLOW_UNAUTHENTICATED_EXPOSURE=true/,
        ),
      },
    ],
    [host],
  );
});

it("reports a failed listener without announcing readiness", async () => {
  const result = runStartup({
    ...credentials,
    HOST: "127.0.0.1",
    PORT: await reservePort(),
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(JSON.parse(result.stderr)).toMatchObject({
    level: "error",
    code: "EADDRINUSE",
    msg: "fatal startup error",
  });
  expect(events(result.stderr, "server_ready")).toEqual([]);
  expect(events(result.stderr, "configuration_error")).toEqual([]);
});

it.each([
  { LOG_LEVEL: "warn", TRELLO_ENABLED_TOOLS: B },
  { LOG_LEVEL: "error", TRELLO_ENABLED_TOOLS: A, TRELLO_DISABLED_TOOLS: A },
  { LOG_LEVEL: "silent" },
])(
  "filters readiness at LOG_LEVEL=$LOG_LEVEL",
  async (env) => {
    const server = await launchServer("stdio", env);
    const { client } = await server.connect();
    await client.listTools();
    await server.stop();
    expect(events(server.stderr(), "server_ready")).toEqual([]);
  },
  15000,
);

it("imports the compiled entrypoint without starting the process", () => {
  const result = runStartup(credentials, [
    ...args.slice(0, -1),
    "--input-type=module",
    "-e",
    'await import("./dist/index.js")',
  ]);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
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

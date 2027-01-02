import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  type Client,
  LATEST_PROTOCOL_VERSION,
} from "@modelcontextprotocol/client";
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
const modernInventory = expectedToolDefinitions(allTools, "modern");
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
    expect(result).toMatchObject({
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
      expect(session.client.getProtocolEra()).toBe("legacy");
      expect(session.client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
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
        expect(result).toMatchObject({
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
      if (names.includes(A)) {
        const result = await session.client.callTool({
          name: A,
          arguments: { boardId: "board1" },
        });
        expect(result.isError).not.toBe(true);
        expect(result.content).toEqual([
          {
            type: "text",
            text: JSON.stringify(
              [{ id: "list1", name: "Fixture list" }],
              null,
              2,
            ),
          },
        ]);
        expect(result.structuredContent).toEqual({
          result: [{ id: "list1", name: "Fixture list" }],
        });
        expect(server.calls()).toBe(names.includes(B) ? 2 : 1);
      }
      const hiddenName = names.includes(B)
        ? names.includes(A) && selectors.TRELLO_ENABLED_TOOLS
          ? "card_get"
          : "made_up_tool"
        : B;
      const beforeRejectedCall = server.calls();
      const logOutput = () =>
        mode === "stdio" ? server.stderr() : server.stdout();
      const invocationCount = (text: string) =>
        text.match(/"msg":"tool invocation started"/g)?.length ?? 0;
      const expectedInvocations =
        Number(names.includes(B)) + Number(names.includes(A));
      await vi.waitFor(() =>
        expect(invocationCount(logOutput())).toBe(expectedInvocations),
      );
      const invocationsBeforeRejectedCall = invocationCount(logOutput());
      await session.expectExcluded(
        hiddenName,
        hiddenName === "card_get" ? { cardId } : {},
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(server.calls()).toBe(beforeRejectedCall);
      expect(invocationCount(logOutput())).toBe(invocationsBeforeRejectedCall);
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
      expect(invocations).toHaveLength(
        Number(names.includes(B)) + Number(names.includes(A)),
      );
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

describe.each(["stdio", "http"] as const)(
  "%s modern 2026-07-28 transport",
  (mode) => {
    it("pins the modern revision and serves a stateless catalog and call", async () => {
      const server = await launchServer(mode, {
        LOG_LEVEL: "debug",
      });
      try {
        const session = await server.connect({ pin: "2026-07-28" });
        expect(session.client.getProtocolEra()).toBe("modern");
        expect(session.client.getNegotiatedProtocolVersion()).toBe(
          "2026-07-28",
        );
        expect(session.client.getServerVersion()).toMatchObject({
          name: "trello-mcp",
          version,
        });
        expect(session.client.getServerCapabilities()?.tools).toBeDefined();
        const { tools } = await inspectDiscovery(
          session.client,
          modernInventory,
          version,
        );
        const cachedCatalog = await session.client.listTools();
        expect(cachedCatalog).toMatchObject({
          ttlMs: 0,
          cacheScope: "private",
        });
        expect(tools.map(({ name }) => name)).toEqual(
          allTools.map(({ name }) => name),
        );
        if (mode === "http") expect(session.http?.sessionId).toBeUndefined();
        const result = await session.client.callTool({
          name: B,
          arguments: {},
        });
        expect(result).toMatchObject({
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
        await session.expectExcluded("made_up_tool");
        expect(server.calls()).toBe(1);
      } finally {
        await server.stop();
      }
    }, 20000);

    it("selects the modern era with automatic negotiation", async () => {
      const server = await launchServer(mode, {
        TRELLO_ENABLED_TOOLS: "auth_whoami",
        TRELLO_DISABLED_TOOLS: "auth_whoami",
      });
      try {
        const session = await server.connect("auto");
        expect(session.client.getProtocolEra()).toBe("modern");
        expect(session.client.getNegotiatedProtocolVersion()).toBe(
          "2026-07-28",
        );
        expect((await session.client.listTools()).tools).toEqual([]);
      } finally {
        await server.stop();
      }
    }, 20000);

    it("applies enabled and disabled selectors without dispatching excluded tools", async () => {
      const server = await launchServer(mode, {
        TRELLO_ENABLED_TOOLS: "auth_whoami,card_get",
        TRELLO_DISABLED_TOOLS: "card_get",
      });
      try {
        const session = await server.connect({ pin: "2026-07-28" });
        const { tools } = await inspectDiscovery(
          session.client,
          expectedToolDefinitions(
            allTools.filter(({ name }) => name === B),
            "modern",
          ),
          version,
        );
        expect(tools.map(({ name }) => name)).toEqual([B]);
        await session.expectExcluded("card_get", { cardId });
        expect(server.calls()).toBe(0);
      } finally {
        await server.stop();
      }
    }, 20000);

    it.each(cases)(
      "preserves modern $label selection, metadata, calls, and rejection boundary",
      async ({ selectors, expected }) => {
        const server = await launchServer(mode, {
          LOG_LEVEL: "debug",
          ...selectors,
        });
        try {
          const session = await server.connect({ pin: "2026-07-28" });
          expect(session.client.getProtocolEra()).toBe("modern");
          expect(session.client.getNegotiatedProtocolVersion()).toBe(
            "2026-07-28",
          );
          expect(session.client.getServerVersion()).toMatchObject({
            name: "trello-mcp",
            version,
          });
          if (mode === "http") expect(session.http?.sessionId).toBeUndefined();
          const names = expected.map(({ name }) => name);
          const expectedModern = expectedToolDefinitions(
            allTools.filter(({ name }) => names.includes(name)),
            "modern",
          );
          const { tools } = await inspectDiscovery(
            session.client,
            expectedModern,
            version,
          );
          expect(tools.map(({ name }) => name)).toEqual(names);
          expect(await session.client.listTools()).toMatchObject({
            ttlMs: 0,
            cacheScope: "private",
          });
          const before = server.calls();
          if (names.includes(A)) {
            const result = await session.client.callTool({
              name: A,
              arguments: { boardId: "board1" },
            });
            expect(result.content).toEqual([
              {
                type: "text",
                text: JSON.stringify(
                  [{ id: "list1", name: "Fixture list" }],
                  null,
                  2,
                ),
              },
            ]);
            expect(result.structuredContent).toEqual([
              { id: "list1", name: "Fixture list" },
            ]);
            expect(server.calls()).toBe(before + 1);
          } else {
            await session.expectExcluded(A, { boardId: "board1" });
            expect(server.calls()).toBe(before);
          }
          if (!names.includes(B)) {
            await session.expectExcluded(B);
            expect(server.calls()).toBe(
              names.includes(A) ? before + 1 : before,
            );
          }
          const hiddenName = names.includes(B)
            ? selectors.TRELLO_ENABLED_TOOLS
              ? "card_get"
              : "made_up_tool"
            : B;
          const callsBeforeHidden = server.calls();
          await session.expectExcluded(
            hiddenName,
            hiddenName === "card_get" ? { cardId } : {},
          );
          expect(server.calls()).toBe(callsBeforeHidden);
          await session.expectExcluded("made_up_tool");
        } finally {
          await server.stop();
        }
        const logs = mode === "stdio" ? server.stderr() : server.stdout();
        const invocations =
          logs.match(/"msg":"tool invocation started"/g) ?? [];
        expect(invocations).toHaveLength(
          Number(expected.some(({ name }) => name === A)),
        );
      },
      20000,
    );

    it("rejects invalid selectors before accepting an explicit modern client", () => {
      const selector = "not-a-built-in-tool";
      expectInvalidStartup(
        {
          ...credentials,
          MCP_AUTH_TOKEN: bearer,
          TRANSPORT: mode,
          TRELLO_ENABLED_TOOLS: selector,
        },
        [{ setting: "TRELLO_ENABLED_TOOLS", position: 1, reason: "unknown" }],
        [selector],
      );
    });
  },
);

it("does not route modern-only HTTP metadata into a legacy session", async () => {
  const server = await launchServer("http", {
    TRELLO_ENABLED_TOOLS: "card_get",
  });
  try {
    const session = await server.connect("legacy");
    const sessionId = session.http?.sessionId;
    expect(sessionId).toBeTruthy();
    const endpoint = server.endpoint;
    if (!endpoint) throw new Error("Expected an HTTP endpoint");

    const reserved = "io.modelcontextprotocol/";
    const modernMeta = {
      [`${reserved}protocolVersion`]: "2026-07-28",
      [`${reserved}clientInfo`]: { name: "transport-test", version: "1" },
      [`${reserved}clientCapabilities`]: {},
    };
    const toolCall = {
      jsonrpc: "2.0",
      id: 300,
      method: "tools/call",
      params: {
        name: "card_get",
        arguments: { cardId: "64b000000000000000000001" },
      },
    };
    const legitimate = await session.client.callTool({
      name: "card_get",
      arguments: { cardId: "64b000000000000000000001" },
    });
    expect(legitimate.isError).not.toBe(true);
    expect(server.calls()).toBe(1);
    const requests: Array<{
      body: unknown;
      headers?: Record<string, string>;
      expectSession?: boolean;
    }> = [
      {
        body: toolCall,
        headers: { "Mcp-Method": "tools/call", "Mcp-Name": "card_get" },
      },
      {
        body: {
          ...toolCall,
          params: {
            ...toolCall.params,
            _meta: {
              [`${reserved}clientInfo`]: modernMeta[`${reserved}clientInfo`],
              [`${reserved}clientCapabilities`]: {},
            },
          },
        },
      },
      {
        body: [toolCall],
        headers: { "MCP-Protocol-Version": "2026-07-28" },
      },
      {
        body: {
          jsonrpc: "2.0",
          id: 301,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "transport-test", version: "1" },
            _meta: {
              [`${reserved}protocolVersion`]: "2026-07-28",
            },
          },
        },
        expectSession: false,
      },
    ];

    for (const request of requests) {
      const before = server.calls();
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`,
          origin,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(request.expectSession === false
            ? {}
            : { "Mcp-Session-Id": sessionId as string }),
          ...request.headers,
        },
        body: JSON.stringify(request.body),
      });
      const text = await response.text();
      const data = text
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice("data: ".length);
      const message = JSON.parse(data ?? text) as
        | { error?: { code?: number; message?: string } }
        | Array<{ error?: { code?: number; message?: string } }>;
      const messages = Array.isArray(message) ? message : [message];
      expect(response.status).toBeLessThan(500);
      expect(messages.some((item) => item.error)).toBe(true);
      if (request.expectSession === false) {
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.headers.get("mcp-session-id")).toBeNull();
      } else {
        expect(response.status).toBeGreaterThanOrEqual(400);
      }
      expect(server.calls()).toBe(before);
    }
  } finally {
    await server.stop();
  }
});

it("rejects malformed, unsupported, and inconsistent raw HTTP requests", async () => {
  const server = await launchServer("http");
  try {
    const endpoint = server.endpoint;
    if (!endpoint) throw new Error("Expected an HTTP endpoint");
    await vi.waitFor(
      async () => {
        expect((await fetch(new URL("/readyz", endpoint))).status).toBe(200);
      },
      { timeout: 10000 },
    );
    const headers = {
      authorization: `Bearer ${bearer}`,
      origin,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };

    const malformed = await fetch(endpoint, {
      method: "POST",
      headers,
      body: "{",
    });
    expect(malformed.status).toBe(400);

    const unsupportedMedia = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, "content-type": "text/plain" },
      body: "{}",
    });
    expect(unsupportedMedia.status).toBe(415);

    const unsupportedMethod = await fetch(endpoint, {
      method: "PATCH",
      headers,
      body: "request body must not be consumed",
    });
    expect(unsupportedMethod.status).toBe(405);
    expect(unsupportedMethod.headers.get("allow")).toBe("GET, POST, DELETE");

    const discover = {
      jsonrpc: "2.0",
      id: 400,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "raw-wire-test",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    };
    const modernBody = JSON.stringify(discover);
    const modernHeaders = {
      ...headers,
      "mcp-method": "server/discover",
      "mcp-protocol-version": "2026-07-28",
    };
    const modernControl = await fetch(endpoint, {
      method: "POST",
      headers: modernHeaders,
      body: modernBody,
    });
    expect(modernControl.status).toBe(200);
    const discoveryResult = (await modernControl.json()) as {
      result?: {
        resultType?: string;
        supportedVersions?: string[];
        capabilities?: { tools?: unknown };
        _meta?: { "io.modelcontextprotocol/serverInfo"?: unknown };
      };
    };
    expect(discoveryResult.result).toMatchObject({
      resultType: "complete",
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: expect.any(Object) },
      _meta: {
        "io.modelcontextprotocol/serverInfo": { name: "trello-mcp", version },
      },
    });

    const metadata = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": {
        name: "raw-wire-test",
        version: "1.0.0",
      },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const modernList = await fetch(endpoint, {
      method: "POST",
      headers: { ...modernHeaders, "mcp-method": "tools/list" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 402,
        method: "tools/list",
        params: { _meta: metadata },
      }),
    });
    expect(modernList.status).toBe(200);
    const modernListResult = (await modernList.json()) as {
      result?: {
        resultType?: string;
        ttlMs?: number;
        cacheScope?: string;
        tools?: unknown[];
      };
    };
    expect(modernListResult.result).toMatchObject({
      resultType: "complete",
      ttlMs: 0,
      cacheScope: "private",
    });
    expect(modernListResult.result?.tools).toHaveLength(allTools.length);

    const rawCallBody = {
      jsonrpc: "2.0",
      id: 403,
      method: "tools/call",
      params: {
        name: "card_get",
        arguments: { cardId },
        _meta: metadata,
      },
    };
    const rawCall = await fetch(endpoint, {
      method: "POST",
      headers: {
        ...modernHeaders,
        "mcp-method": "tools/call",
        "mcp-name": "card_get",
      },
      body: JSON.stringify(rawCallBody),
    });
    expect(rawCall.status).toBe(200);
    const rawCallResult = (await rawCall.json()) as {
      result?: { resultType?: string; structuredContent?: unknown };
    };
    expect(rawCallResult.result).toMatchObject({
      resultType: "complete",
      structuredContent: { id: cardId, name: "Fixture card" },
    });
    expect(server.calls()).toBe(1);

    for (const headersWithoutAgreement of [
      { ...headers, "mcp-protocol-version": "2026-07-28" },
      { ...modernHeaders, "mcp-method": "tools/call" },
      {
        ...modernHeaders,
        "mcp-method": "tools/list",
        "mcp-name": "card_get",
      },
      {
        ...modernHeaders,
        "mcp-method": "tools/call",
        "mcp-name": "board_get",
      },
    ]) {
      const invalidAgreement = await fetch(endpoint, {
        method: "POST",
        headers: headersWithoutAgreement,
        body: JSON.stringify({ ...rawCallBody, id: 405 }),
      });
      expect(invalidAgreement.status).toBe(400);
      await expect(invalidAgreement.json()).resolves.toMatchObject({
        error: { code: -32020 },
      });
      expect(server.calls()).toBe(1);
    }

    const unsupportedVersion = await fetch(endpoint, {
      method: "POST",
      headers: { ...modernHeaders, "mcp-protocol-version": "2099-01-01" },
      body: JSON.stringify({
        ...discover,
        params: {
          _meta: {
            ...discover.params._meta,
            "io.modelcontextprotocol/protocolVersion": "2099-01-01",
          },
        },
      }),
    });
    expect(unsupportedVersion.status).toBe(400);
    await expect(unsupportedVersion.json()).resolves.toMatchObject({
      error: { code: -32022 },
    });

    const missingVersion = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, "mcp-method": "server/discover" },
      body: modernBody,
    });
    expect(missingVersion.status).toBe(400);
    await expect(missingVersion.json()).resolves.toMatchObject({
      error: { code: -32020 },
    });

    const inconsistentVersion = await fetch(endpoint, {
      method: "POST",
      headers: { ...modernHeaders, "mcp-protocol-version": "2025-11-25" },
      body: modernBody,
    });
    expect(inconsistentVersion.status).toBe(400);
    await expect(inconsistentVersion.json()).resolves.toMatchObject({
      error: { code: -32020 },
    });

    const missingClaim = await fetch(endpoint, {
      method: "POST",
      headers: modernHeaders,
      body: JSON.stringify({
        ...discover,
        params: {
          _meta: {
            "io.modelcontextprotocol/clientInfo": {
              name: "raw-wire-test",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    expect(missingClaim.status).toBe(400);
    await expect(missingClaim.json()).resolves.toMatchObject({
      error: { code: -32602 },
    });

    const legacyHeaders = {
      ...headers,
      "mcp-protocol-version": "2025-11-25",
    };
    const legacyBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 401,
      method: "tools/list",
    });
    const missingSession = await fetch(endpoint, {
      method: "POST",
      headers: legacyHeaders,
      body: legacyBody,
    });
    expect(missingSession.status).toBe(400);
    const unknownSession = await fetch(endpoint, {
      method: "POST",
      headers: { ...legacyHeaders, "mcp-session-id": "unknown-session" },
      body: legacyBody,
    });
    expect(unknownSession.status).toBe(404);
    expect(server.calls()).toBe(1);
  } finally {
    await server.stop();
  }
}, 20000);

it.each(["legacy", "modern"] as const)(
  "drains an active %s stdio call before exiting on SIGTERM",
  async (era) => {
    const server = await launchServer("stdio", {
      TRELLO_ENABLED_TOOLS: "card_get",
      FIXTURE_DELAY_MS: "325",
    });
    try {
      const session = await server.connect(
        era === "legacy" ? "legacy" : { pin: "2026-07-28" },
      );
      const pending = session.client.callTool({
        name: "card_get",
        arguments: { cardId: "delay" },
      });
      await vi.waitFor(() => expect(server.calls()).toBe(1));
      expect(await server.signal("SIGTERM")).toEqual({
        code: 0,
        signal: null,
      });
      const result = await pending;
      expect(result.content).toEqual([
        {
          type: "text",
          text: JSON.stringify(
            { id: "delay", name: "Delayed fixture card" },
            null,
            2,
          ),
        },
      ]);
    } finally {
      await server.stop();
    }
  },
);

it("closes an active legacy HTTP event stream during shutdown", async () => {
  const server = await launchServer("http");
  try {
    const endpoint = server.endpoint;
    if (!endpoint) throw new Error("Expected an HTTP endpoint");
    await vi.waitFor(
      async () => {
        expect((await fetch(new URL("/readyz", endpoint))).status).toBe(200);
      },
      { timeout: 10000 },
    );
    const initialization = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        origin,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 500,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "raw-stream-test", version: "1.0.0" },
        },
      }),
    });
    expect(initialization.status).toBe(200);
    const sessionId = initialization.headers.get("mcp-session-id");
    if (!sessionId) throw new Error("Expected an initialized HTTP session");
    const initialized = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        origin,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
        "mcp-session-id": sessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    });
    expect(initialized.status).toBe(202);
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        authorization: `Bearer ${bearer}`,
        origin,
        accept: "text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        "mcp-session-id": sessionId,
      },
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Expected an active event stream");
    const next = (async () => {
      let result = await reader.read();
      while (!result.done) result = await reader.read();
      return result;
    })();
    expect(await server.signal("SIGTERM")).toEqual({
      code: 0,
      signal: null,
    });
    let timeout: NodeJS.Timeout | undefined;
    try {
      const closed = await Promise.race([
        next,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("HTTP event stream did not close")),
            4000,
          );
        }),
      ]);
      expect(closed.done).toBe(true);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } finally {
    await server.stop();
  }
}, 20000);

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

it("keeps modern catalogs isolated across differently configured processes", async () => {
  const full = await launchServer("stdio");
  const subset = await launchServer("http", {
    TRELLO_ENABLED_TOOLS: "board_lists,list_cards,card_get",
  });
  const first = await full.connect({ pin: "2026-07-28" });
  const second = await subset.connect({ pin: "2026-07-28" });
  const fullCatalog = await inspectDiscovery(
    first.client,
    modernInventory,
    version,
  );
  const subsetExpected = expectedToolDefinitions(
    allTools.filter(({ name }) =>
      ["board_lists", "list_cards", "card_get"].includes(name),
    ),
    "modern",
  );
  const subsetCatalog = await inspectDiscovery(
    second.client,
    subsetExpected,
    version,
  );
  expect(fullCatalog.tools).toHaveLength(77);
  expect(subsetCatalog.tools.map(({ name }) => name)).toEqual(
    subsetExpected.map(({ name }) => name),
  );
  expect(fullCatalog.tools).not.toEqual(subsetCatalog.tools);
  await expectSelectedCalls(second.client);
  await second.expectExcluded(B);
  expect(subset.calls()).toBe(3);
  expect(full.calls()).toBe(0);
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

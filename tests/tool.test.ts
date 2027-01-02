import { Client } from "@modelcontextprotocol/client";
import { ToolAnnotationsSchema } from "@modelcontextprotocol/core";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { TrelloClient } from "../src/trello/client.js";
import { allTools } from "../src/trello/tools.js";
import { PermissionError } from "../src/utils/errors.js";
import { createLogger } from "../src/utils/logger.js";
import { defineTool, registerTool } from "../src/utils/tool.js";

const fixtureAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const logger = {
  child: () => logger,
  debug: vi.fn(),
  warn: vi.fn(),
};

const trello = {
  withLogger: async <T>(_logger: unknown, operation: () => Promise<T>) =>
    operation(),
};

type RegisteredHandler = (
  input: unknown,
  context: { mcpReq: { signal: AbortSignal } },
) => Promise<unknown>;

function requestContext(): { mcpReq: { signal: AbortSignal } } {
  return { mcpReq: { signal: new AbortController().signal } };
}

function fakeServer(): {
  server: { registerTool: ReturnType<typeof vi.fn> };
  handlers: RegisteredHandler[];
} {
  const handlers: RegisteredHandler[] = [];
  return {
    server: {
      registerTool: vi.fn(
        (_name: string, _options: unknown, handler: RegisteredHandler) =>
          handlers.push(handler),
      ),
    },
    handlers,
  };
}

describe("registerTool", () => {
  it("rejects invalid input before the handler runs", async () => {
    const server = new McpServer(
      { name: "tool-validation-test", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    const handler = vi.fn(async () => ({ ok: true }));
    const tool = defineTool({
      name: "test_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ id: z.string().min(1) }),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler,
    });

    registerTool(server, tool, {
      trello: trello as never,
      logger: logger as never,
    });
    const [serverTransport, clientTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({
      name: "tool-validation-test",
      version: "1.0.0",
    });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      await expect(
        client.callTool({ name: tool.name, arguments: { id: "" } }),
      ).resolves.toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("Input validation error") }],
      });
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("applies input defaults and transforms exactly once on the SDK wire", async () => {
    const server = new McpServer(
      { name: "tool-schema-test", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    let transformCount = 0;
    const handler = vi.fn(async (input: { value: string; count: number }) => ({
      value: input.value,
      count: input.count,
    }));
    const tool = defineTool({
      name: "test_schema_tool",
      description: "test complete Standard Schema registration",
      annotations: fixtureAnnotations,
      inputSchema: z.object({
        value: z.string().transform((value) => {
          transformCount += 1;
          return value.trim();
        }),
        count: z.number().default(3),
      }),
      outputSchema: z.object({ value: z.string(), count: z.number() }).strict(),
      handler,
    });
    registerTool(server, tool, {
      trello: trello as never,
      logger: logger as never,
    });
    const [serverTransport, clientTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "tool-schema-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      await expect(
        client.callTool({
          name: tool.name,
          arguments: { value: "  normalized  " },
        }),
      ).resolves.toMatchObject({
        content: [
          {
            type: "text",
            text: JSON.stringify({ value: "normalized", count: 3 }, null, 2),
          },
        ],
      });
      expect(handler).toHaveBeenCalledWith(
        { value: "normalized", count: 3 },
        expect.objectContaining({ requestId: expect.any(String) }),
      );
      expect(transformCount).toBe(1);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("propagates an SDK-cancelled tools/call into the mocked Trello fetch", async () => {
    const config = loadConfig({
      TRELLO_API_KEY: "synthetic-sdk-cancel-key",
      TRELLO_TOKEN: "synthetic-sdk-cancel-token",
      TRANSPORT: "stdio",
      LOG_LEVEL: "silent",
    });
    let requestSignal: AbortSignal | undefined;
    let startedResolve: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      requestSignal = init?.signal ?? undefined;
      if (!requestSignal)
        throw new Error("Expected the request to carry an abort signal.");
      startedResolve?.();
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener(
          "abort",
          () => reject(requestSignal?.reason),
          { once: true },
        );
      });
    });
    const appLogger = createLogger(config);
    const trello = new TrelloClient(config, { fetcher, logger: appLogger });
    const app = createServer(config, appLogger, { trello });
    const [serverTransport, clientTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "cancellation-test", version: "1.0.0" });
    try {
      await app.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const controller = new AbortController();
      const pending = client.callTool(
        { name: "auth_whoami", arguments: {} },
        { signal: controller.signal },
      );
      await started;
      controller.abort("synthetic-cancellation-reason");
      await expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(requestSignal?.aborted).toBe(true));
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await app.mcp.close();
    }
  });

  it("forwards annotations unchanged and wraps successful output as JSON text", async () => {
    const { server, handlers } = fakeServer();
    const tool = defineTool({
      name: "test_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({ id: z.string() }).strict(),
      handler: async ({ id }) => ({ id }),
    });

    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    expect(server.registerTool.mock.calls[0]?.[1].annotations).toBe(
      fixtureAnnotations,
    );
    await expect(
      handlers[0]?.({ id: "card1" }, requestContext()),
    ).resolves.toEqual({
      content: [
        { type: "text", text: JSON.stringify({ id: "card1" }, null, 2) },
      ],
      structuredContent: { id: "card1" },
    });
  });

  it("maps permission errors to MCP invalid request errors with details", async () => {
    const { server, handlers } = fakeServer();
    const tool = defineTool({
      name: "test_permission_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ boardId: z.string() }),
      outputSchema: z.object({}).strict(),
      handler: async ({ boardId }) => {
        throw new PermissionError(
          `Trello denied access to board ${boardId}; the configured token is valid but lacks the required permission.`,
          { status: 403, resourceType: "board", resourceId: boardId },
        );
      },
    });

    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    await expect(
      handlers[0]?.({ boardId: "private-board" }, requestContext()),
    ).rejects.toEqual(
      expect.objectContaining({
        code: -32600,
        message: expect.stringContaining("lacks the required permission"),
        data: {
          status: 403,
          resourceType: "board",
        },
      }),
    );
  });

  it("logs safe error metadata without messages or private resource identifiers", async () => {
    logger.warn.mockClear();
    const { server, handlers } = fakeServer();
    const privateResource =
      "https://trello.com/c/AbCd1234/private-title?key=secret-key&token=secret-token";
    const tool = defineTool({
      name: "test_private_error",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ cardId: z.string() }),
      outputSchema: z.object({}).strict(),
      handler: async ({ cardId }) => {
        throw new PermissionError(`Trello denied access to card ${cardId}.`, {
          status: 403,
          resourceType: "card",
          resourceId: cardId,
          trelloMessage: "private upstream response",
        });
      },
    });

    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    await expect(
      handlers[0]?.({ cardId: privateResource }, requestContext()),
    ).rejects.toEqual(expect.objectContaining({ code: -32600 }));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        errorType: "PermissionError",
        resourceType: "card",
        statusCode: 403,
      }),
      "tool invocation failed",
    );

    const logged = JSON.stringify(logger.warn.mock.calls.at(-1));
    expect(logged).not.toContain(privateResource);
    expect(logged).not.toContain("private-title");
    expect(logged).not.toContain("secret-key");
    expect(logged).not.toContain("secret-token");
    expect(logged).not.toContain("private upstream response");
  });

  it("replaces unclassified error messages before returning or logging them", async () => {
    logger.warn.mockClear();
    const { server, handlers } = fakeServer();
    const secret = "private-path?key=sentinel-key&token=sentinel-token";
    const tool = defineTool({
      name: "test_unknown_error",
      description: "test safe unknown error handling",
      annotations: fixtureAnnotations,
      inputSchema: z.object({}),
      outputSchema: z.object({}).strict(),
      handler: async () => {
        throw new Error(secret);
      },
    });
    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    await expect(handlers[0]?.({}, requestContext())).rejects.toMatchObject({
      code: -32603,
      message: "Tool operation failed.",
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      "sentinel-key",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      "sentinel-token",
    );
  });
});

describe("Trello tool names", () => {
  it("omit the redundant server prefix and remain unique MCP names", () => {
    const names = allTools.map(({ name }) => name);

    expect(names).toHaveLength(77);
    expect(names.every((name) => !name.startsWith("trello_"))).toBe(true);
    expect(new Set(names).size).toBe(names.length);

    for (const name of names) {
      expect(name).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    }
  });
});

describe("Trello tool annotations", () => {
  it("declares all four MCP hints and marks every tool as open-world", () => {
    for (const { name, annotations } of allTools) {
      expect(ToolAnnotationsSchema.parse(annotations), name).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        idempotentHint: expect.any(Boolean),
        openWorldHint: true,
      });
    }
  });

  it.each([
    {
      effect: "read token metadata, collections, and search results",
      names: ["auth_token_info", "board_cards", "search"],
      hints: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    {
      effect: "create resources or comments that can be duplicated",
      names: ["card_create", "card_comment_add", "card_label_create_and_add"],
      hints: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    {
      effect: "add existing associations with unspecified replay effects",
      names: ["card_label_add", "card_member_add"],
      hints: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    {
      effect:
        "replace or clear an exact value, archive state, or checked state",
      names: [
        "card_update",
        "card_archive",
        "list_archive",
        "card_due_date_set",
        "card_checklist_item_set_checked",
        "card_cover_set",
        "card_custom_field_set",
        "card_custom_field_clear",
      ],
      hints: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    {
      effect: "delete a resource or remove a specific association only once",
      names: [
        "card_delete",
        "label_delete",
        "card_label_remove",
        "card_member_remove",
      ],
      hints: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    {
      effect: "recompute relative positions or move a list and its cards",
      names: [
        "card_position_set",
        "card_move",
        "list_update",
        "list_move_to_board",
        "card_checklist_update",
        "card_checklist_item_update",
        "card_checklist_item_move",
      ],
      hints: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    {
      effect:
        "create attachments and allow setCover to replace the current cover",
      names: ["card_attachment_add_url", "card_attachment_upload"],
      hints: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
  ])("marks tools that $effect", ({ names, hints }) => {
    for (const name of names) {
      const tool = allTools.find((candidate) => candidate.name === name);
      expect(tool?.annotations, name).toEqual({
        ...hints,
        openWorldHint: true,
      });
    }
  });
});

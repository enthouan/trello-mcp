import { ToolAnnotationsSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { allTools } from "../src/trello/tools.js";
import { PermissionError } from "../src/utils/errors.js";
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

type RegisteredHandler = (input: unknown) => Promise<unknown>;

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
    const { server, handlers } = fakeServer();
    const handler = vi.fn(async () => ({ ok: true }));
    const tool = defineTool({
      name: "test_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ id: z.string().min(1) }),
      handler,
    });

    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    await expect(handlers[0]?.({ id: "" })).rejects.toMatchObject({
      code: -32602,
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("forwards annotations unchanged and wraps successful output as JSON text", async () => {
    const { server, handlers } = fakeServer();
    const tool = defineTool({
      name: "test_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ id: z.string() }),
      handler: async ({ id }) => ({ id }),
    });

    registerTool(server as never, tool, {
      trello: trello as never,
      logger: logger as never,
    });

    expect(server.registerTool.mock.calls[0]?.[1].annotations).toBe(
      fixtureAnnotations,
    );
    await expect(handlers[0]?.({ id: "card1" })).resolves.toEqual({
      content: [
        { type: "text", text: JSON.stringify({ id: "card1" }, null, 2) },
      ],
    });
  });

  it("maps permission errors to MCP invalid request errors with details", async () => {
    const { server, handlers } = fakeServer();
    const tool = defineTool({
      name: "test_permission_tool",
      description: "test",
      annotations: fixtureAnnotations,
      inputSchema: z.object({ boardId: z.string() }),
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

    await expect(handlers[0]?.({ boardId: "private-board" })).rejects.toEqual(
      expect.objectContaining({
        code: -32600,
        message: expect.stringContaining("lacks the required permission"),
        data: {
          status: 403,
          resourceType: "board",
          resourceId: "private-board",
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

    await expect(handlers[0]?.({ cardId: privateResource })).rejects.toEqual(
      expect.objectContaining({ code: -32600 }),
    );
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

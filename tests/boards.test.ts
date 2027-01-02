import { describe, expect, it, vi } from "vitest";
import { boardTools } from "../src/trello/boards.js";
import { AuthError } from "../src/utils/errors.js";

type BoardTool = (typeof boardTools)[number];

function getBoardTool<TName extends BoardTool["name"]>(
  name: TName,
): Extract<BoardTool, { name: TName }> {
  const tool = boardTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`Missing board tool: ${name}`);
  }
  return tool as Extract<BoardTool, { name: TName }>;
}

describe("board tools", () => {
  it("lists the current member's open boards by default", async () => {
    const tool = getBoardTool("list_boards");
    const trello = {
      request: vi.fn(async () => [{ id: "board1", name: "Jobs" }]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({}), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([{ id: "board1", name: "Jobs" }]);
    expect(trello.request).toHaveBeenCalledWith(
      "/members/me/boards",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ filter: "open" }),
      }),
    );
  });

  it("creates a private board by default", async () => {
    const tool = getBoardTool("board_create");
    const trello = {
      request: vi.fn(async () => ({
        id: "board1",
        name: "Roadmap",
        prefs: { permissionLevel: "private" },
      })),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ name: "Roadmap" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual({
      id: "board1",
      name: "Roadmap",
      prefs: { permissionLevel: "private" },
    });
    expect(trello.request).toHaveBeenCalledWith(
      "/boards",
      expect.anything(),
      expect.objectContaining({
        method: "POST",
        query: {
          name: "Roadmap",
          prefs_permissionLevel: "private",
        },
        resourceType: "board creation",
      }),
    );
    expect(
      (
        trello.request.mock.calls[0] as unknown as [unknown, unknown, object]
      )[2],
    ).not.toHaveProperty("resourceId");
  });

  it("creates a board with optional description, workspace, and permission level", async () => {
    const tool = getBoardTool("board_create");
    const trello = {
      request: vi.fn(async () => ({
        desc: "Planning board",
        id: "board1",
        idOrganization: "workspace1",
        name: "Roadmap",
        prefs: { permissionLevel: "org" },
      })),
    };

    await expect(
      tool.handler(
        tool.inputSchema.parse({
          desc: "Planning board",
          name: "Roadmap",
          permissionLevel: "org",
          workspaceId: "workspace1",
        }),
        {
          trello: trello as never,
          logger: {} as never,
          requestId: "req1",
        },
      ),
    ).resolves.toEqual({
      desc: "Planning board",
      id: "board1",
      idOrganization: "workspace1",
      name: "Roadmap",
      prefs: { permissionLevel: "org" },
    });
    expect(trello.request).toHaveBeenCalledWith(
      "/boards",
      expect.anything(),
      expect.objectContaining({
        method: "POST",
        query: {
          desc: "Planning board",
          idOrganization: "workspace1",
          name: "Roadmap",
          prefs_permissionLevel: "org",
        },
        resourceType: "board creation",
      }),
    );
    expect(
      (
        trello.request.mock.calls[0] as unknown as [unknown, unknown, object]
      )[2],
    ).not.toHaveProperty("resourceId");
  });

  it("rejects invalid board creation input before requesting Trello", () => {
    const tool = getBoardTool("board_create");

    expect(() => tool.inputSchema.parse({ name: "" })).toThrow();
    expect(() => tool.inputSchema.parse({ name: "   " })).toThrow();
    expect(() =>
      tool.inputSchema.parse({ name: "Roadmap", permissionLevel: "team" }),
    ).toThrow();
  });

  it("parses created board metadata useful for follow-up tools", async () => {
    const tool = getBoardTool("board_create");
    const trello = {
      request: vi.fn(
        async (_path: string, schema: { parse: (value: unknown) => unknown }) =>
          schema.parse({
            closed: false,
            desc: "Planning board",
            id: "board1",
            idOrganization: "workspace1",
            name: "Roadmap",
            prefs: {
              canBePrivate: true,
              permissionLevel: "private",
            },
            shortUrl: "https://trello.com/b/abc123",
            url: "https://trello.com/b/abc123/roadmap",
          }),
      ),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ name: "Roadmap" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toMatchObject({
      closed: false,
      desc: "Planning board",
      id: "board1",
      idOrganization: "workspace1",
      name: "Roadmap",
      prefs: { permissionLevel: "private" },
      shortUrl: "https://trello.com/b/abc123",
      url: "https://trello.com/b/abc123/roadmap",
    });
  });

  it("gets board details with common preferences and label names by default", async () => {
    const tool = getBoardTool("board_get");
    const trello = {
      request: vi.fn(async () => ({
        id: "board1",
        name: "Personal",
        prefs: { cardCovers: true, calendarFeedEnabled: false },
        labelNames: { green: "Home" },
      })),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual({
      id: "board1",
      name: "Personal",
      prefs: { cardCovers: true, calendarFeedEnabled: false },
      labelNames: { green: "Home" },
    });
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({
          fields: expect.stringContaining("prefs"),
        }),
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("adds the required board name field when minimizing board fields", async () => {
    const tool = getBoardTool("board_get");
    const trello = {
      request: vi.fn(async () => ({
        id: "board1",
        name: "Personal",
        prefs: { cardCovers: true },
      })),
    };

    await expect(
      tool.handler(
        tool.inputSchema.parse({ boardId: "board1", fields: "prefs" }),
        {
          trello: trello as never,
          logger: {} as never,
          requestId: "req1",
        },
      ),
    ).resolves.toEqual({
      id: "board1",
      name: "Personal",
      prefs: { cardCovers: true },
    });
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1",
      expect.anything(),
      expect.objectContaining({
        query: { fields: "prefs,name" },
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("gets a single board field", async () => {
    const tool = getBoardTool("board_field_get");
    const trello = {
      request: vi.fn(async () => ({ cardCovers: true })),
    };

    await expect(
      tool.handler(
        tool.inputSchema.parse({ boardId: "board 1", field: "prefs" }),
        {
          trello: trello as never,
          logger: {} as never,
          requestId: "req1",
        },
      ),
    ).resolves.toEqual({ cardCovers: true });
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board%201/prefs",
      expect.anything(),
      expect.objectContaining({ resourceType: "board", resourceId: "board 1" }),
    );
  });

  it("parses board action audit defaults", () => {
    const tool = getBoardTool("board_actions");

    expect(tool.inputSchema.parse({ boardId: "board1" })).toMatchObject({
      boardId: "board1",
      fields: "id,type,date,data,idMemberCreator",
      filter: "all",
      limit: 50,
      page: 0,
      member: false,
      memberCreator: true,
      memberCreatorFields: "username,fullName,initials,avatarUrl",
    });
  });

  it("lists board actions with bounded paging and member output shaping", async () => {
    const tool = getBoardTool("board_actions");
    const trello = {
      request: vi.fn(
        async (_path: string, schema: { parse: (value: unknown) => unknown }) =>
          schema.parse([
            {
              id: "action1",
              type: "commentCard",
              date: "2026-06-01T00:00:00.000Z",
              data: {
                text: "Ready",
                board: { id: "board1", name: "Roadmap" },
              },
              display: { translationKey: "action_comment_on_card" },
              member: {
                id: "member1",
                fullName: "Ada Lovelace",
                username: "ada",
              },
              memberCreator: {
                id: "member2",
                fullName: "Grace Hopper",
                username: "grace",
              },
            },
          ]),
      ),
    };

    await expect(
      tool.handler(
        tool.inputSchema.parse({
          boardId: "board1",
          filter: "commentCard",
          fields: "date,display,data",
          limit: 25,
          since: "2026-06-01T00:00:00.000Z",
          before: null,
          page: 2,
          member: true,
          memberFields: "fullName,username",
          memberCreator: true,
          memberCreatorFields: "fullName,username",
        }),
        {
          trello: trello as never,
          logger: {} as never,
          requestId: "req1",
        },
      ),
    ).resolves.toEqual([
      {
        id: "action1",
        type: "commentCard",
        date: "2026-06-01T00:00:00.000Z",
        data: {
          text: "Ready",
          board: { id: "board1", name: "Roadmap" },
        },
        display: { translationKey: "action_comment_on_card" },
        member: {
          id: "member1",
          fullName: "Ada Lovelace",
          username: "ada",
        },
        memberCreator: {
          id: "member2",
          fullName: "Grace Hopper",
          username: "grace",
        },
      },
    ]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/actions",
      expect.anything(),
      expect.objectContaining({
        query: {
          filter: "commentCard",
          fields: "date,display,data,id,type,idMemberCreator",
          limit: 25,
          since: "2026-06-01T00:00:00.000Z",
          before: null,
          page: 2,
          member: true,
          member_fields: "fullName,username",
          memberCreator: true,
          memberCreator_fields: "fullName,username",
        },
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("lists open board lists by default", async () => {
    const tool = getBoardTool("board_lists");
    const trello = {
      request: vi.fn(async () => [{ id: "list1", name: "Today" }]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([{ id: "list1", name: "Today" }]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/lists",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ filter: "open" }),
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("adds required names when minimizing board cards and lists", async () => {
    const boardCardsTool = getBoardTool("board_cards");
    const boardListsTool = getBoardTool("board_lists");
    const trello = {
      request: vi.fn(async (path: string) =>
        path.endsWith("/cards")
          ? [{ id: "card1", name: "Pay bills", labels: [] }]
          : [{ id: "list1", name: "Today", closed: false }],
      ),
    };

    await boardCardsTool.handler(
      boardCardsTool.inputSchema.parse({
        boardId: "board1",
        fields: "labels,idLabels",
      }),
      { trello: trello as never, logger: {} as never, requestId: "req1" },
    );
    await boardListsTool.handler(
      boardListsTool.inputSchema.parse({ boardId: "board1", fields: "closed" }),
      { trello: trello as never, logger: {} as never, requestId: "req2" },
    );

    expect(trello.request).toHaveBeenNthCalledWith(
      1,
      "/boards/board1/cards",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ fields: "labels,idLabels,name" }),
      }),
    );
    expect(trello.request).toHaveBeenNthCalledWith(
      2,
      "/boards/board1/lists",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ fields: "closed,name" }),
      }),
    );
  });

  it("lists open board cards by default", async () => {
    const tool = getBoardTool("board_cards");
    const trello = {
      request: vi.fn(async () => [{ id: "card1", name: "Pay bills" }]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([{ id: "card1", name: "Pay bills" }]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/cards",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ filter: "open" }),
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("passes paging cursors and shaped fields to board card reads", async () => {
    const tool = getBoardTool("board_cards");
    const trello = {
      request: vi.fn(async () => [{ id: "card1", name: "Pay bills" }]),
    };

    await expect(
      tool.handler(
        tool.inputSchema.parse({
          boardId: "board1",
          fields: "due",
          limit: 25,
          since: "2026-06-01T00:00:00.000Z",
          before: null,
        }),
        {
          trello: trello as never,
          logger: {} as never,
          requestId: "req1",
        },
      ),
    ).resolves.toEqual([{ id: "card1", name: "Pay bills" }]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/cards",
      expect.anything(),
      expect.objectContaining({
        query: {
          filter: "open",
          fields: "due,name",
          limit: 25,
          since: "2026-06-01T00:00:00.000Z",
          before: null,
        },
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("lists board custom field definitions", async () => {
    const tool = getBoardTool("board_custom_fields");
    const trello = {
      request: vi.fn(async () => [
        {
          id: "field1",
          idModel: "board1",
          modelType: "board",
          name: "Priority",
          type: "list",
          options: [{ id: "option1", value: { text: "High" } }],
        },
      ]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([
      {
        id: "field1",
        idModel: "board1",
        modelType: "board",
        name: "Priority",
        type: "list",
        options: [{ id: "option1", value: { text: "High" } }],
      },
    ]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/customFields",
      expect.anything(),
      expect.objectContaining({
        resourceType: "board custom fields",
        resourceId: "board1",
      }),
    );
  });

  it("lists board labels with a default limit and fields", async () => {
    const tool = getBoardTool("board_labels");
    const trello = {
      request: vi.fn(async () => [
        { id: "label1", idBoard: "board1", name: "Urgent", color: "red" },
      ]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([
      { id: "label1", idBoard: "board1", name: "Urgent", color: "red" },
    ]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/labels",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({
          limit: 50,
          fields: "name,color,uses",
        }),
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("lists board members", async () => {
    const tool = getBoardTool("board_members");
    const trello = {
      request: vi.fn(async () => [{ id: "member1", fullName: "Ada Lovelace" }]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([{ id: "member1", fullName: "Ada Lovelace" }]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/members",
      expect.anything(),
      expect.objectContaining({
        query: { fields: "username,fullName,initials,avatarUrl" },
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("lists board memberships with member details", async () => {
    const tool = getBoardTool("board_memberships");
    const trello = {
      request: vi.fn(async () => [
        { id: "membership1", idMember: "member1", memberType: "admin" },
      ]),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).resolves.toEqual([
      { id: "membership1", idMember: "member1", memberType: "admin" },
    ]);
    expect(trello.request).toHaveBeenCalledWith(
      "/boards/board1/memberships",
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({
          filter: "all",
          member: true,
          member_fields: "username,fullName,initials,avatarUrl",
        }),
        resourceType: "board",
        resourceId: "board1",
      }),
    );
  });

  it("accepts Trello-supported board membership filters only", () => {
    const tool = getBoardTool("board_memberships");

    expect(
      tool.inputSchema.parse({ boardId: "board1", filter: "admins" }).filter,
    ).toBe("admins");
    expect(() =>
      tool.inputSchema.parse({ boardId: "board1", filter: "active" }),
    ).toThrow();
  });

  it("propagates board permission errors from Trello", async () => {
    const tool = getBoardTool("board_cards");
    const trello = {
      request: vi.fn(async () => {
        throw new AuthError("Trello authentication failed; check credentials.");
      }),
    };

    await expect(
      tool.handler(tool.inputSchema.parse({ boardId: "board1" }), {
        trello: trello as never,
        logger: {} as never,
        requestId: "req1",
      }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects empty board ids before requesting Trello", async () => {
    const boardGet = getBoardTool("board_get");
    const boardActions = getBoardTool("board_actions");
    const trello = { request: vi.fn() };

    expect(() => boardGet.inputSchema.parse({ boardId: "" })).toThrow();
    expect(() => boardActions.inputSchema.parse({ boardId: "" })).toThrow();
    expect(trello.request).not.toHaveBeenCalled();
  });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  createMcpHandler,
  InMemoryTransport,
} from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { expectedToolDefinitions } from "../scripts/lib/mcp-discovery.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { TrelloClient } from "../src/trello/client.js";
import { toolOutputSchemas } from "../src/trello/output-schemas.js";
import { allTools } from "../src/trello/tools.js";
import { createLogger } from "../src/utils/logger.js";
import { asStructuredResult } from "../src/utils/tool.js";

const member = {
  id: "member-1",
  username: "fixture-member",
  fullName: "Fixture Member",
};
const board = {
  id: "board-1",
  name: "Fixture board",
  idOrganization: null,
  prefs: { permissionLevel: "private", hideVotes: false },
};
const list = {
  id: "list-1",
  name: "Fixture list",
  idBoard: "board-1",
  closed: false,
};
const card = {
  id: "card-1",
  name: "Fixture card",
  idBoard: "board-1",
  idList: "list-1",
  due: null,
  dueComplete: false,
};
const label = {
  id: "label-1",
  idBoard: "board-1",
  name: "Fixture label",
  color: "blue",
};
const organization = {
  id: "workspace-1",
  name: "Fixture workspace",
  displayName: "Fixture workspace",
  website: null,
};
const action = {
  id: "action-1",
  type: "commentCard",
  date: "2027-01-01T12:00:00.000Z",
  data: { text: "Fixture comment" },
  memberCreator: member,
};
const checklistItem = {
  id: "check-item-1",
  idChecklist: "checklist-1",
  name: "Fixture item",
  state: "incomplete",
  due: null,
  dueReminder: 0,
};
const checklist = {
  id: "checklist-1",
  name: "Fixture checklist",
  idBoard: "board-1",
  idCard: "card-1",
  checkItems: [checklistItem],
};
const attachment = {
  id: "attachment-1",
  name: "Fixture attachment",
  url: "https://example.com/attachment.txt",
  bytes: 0,
  isUpload: false,
};
const customFieldOption = {
  id: "option-1",
  idCustomField: "field-1",
  value: { text: "Fixture option" },
};
const customField = {
  id: "field-1",
  idModel: "board-1",
  modelType: "board" as const,
  name: "Fixture field",
  type: "list" as const,
  options: [customFieldOption],
};
const customFieldItem = {
  id: "field-item-1",
  idCustomField: "field-1",
  modelType: "card" as const,
  value: { text: "Fixture value" },
};
const membership = {
  id: "membership-1",
  idMember: "member-1",
  memberType: "normal",
  member,
};

const successfulFixtures: Record<string, unknown> = {};
function assign(names: readonly string[], value: unknown): void {
  for (const name of names) successfulFixtures[name] = value;
}

assign(["auth_whoami", "member_get"], member);
assign(["auth_token_info"], {
  id: "token-1",
  identifier: "desktop client",
  idMember: "member-1",
  dateCreated: "2026-01-01T00:00:00.000Z",
  dateExpires: null,
  permissions: [
    {
      idModel: "board-1",
      modelType: "board",
      read: true,
      write: false,
      scope: "accounts",
    },
  ],
});
assign(["list_boards", "workspace_boards", "member_boards"], [board]);
assign(["board_create", "board_get", "card_board"], board);
assign(["board_field_get"], { hideVotes: false, permissionLevel: "private" });
assign(
  ["board_actions", "workspace_actions", "list_actions", "card_actions"],
  [action],
);
assign(["board_lists"], [list]);
assign(["board_cards", "member_cards", "list_cards"], [card]);
assign(["board_custom_fields"], [customField]);
assign(["board_labels"], [label]);
assign(["board_members"], [member]);
assign(["board_memberships"], [membership]);
assign(["list_workspaces", "member_workspaces"], [organization]);
assign(["workspace_get"], organization);
assign(["workspace_members", "card_members"], [member]);
assign(
  [
    "list_get",
    "list_create",
    "list_update",
    "list_archive",
    "list_move_to_board",
    "card_list",
  ],
  list,
);
assign(
  ["label_get", "label_create", "label_update", "card_label_create_and_add"],
  label,
);
assign(
  [
    "label_delete",
    "card_delete",
    "card_attachment_delete",
    "card_checklist_delete",
    "card_checklist_item_delete",
    "card_comment_delete",
  ],
  { _value: null },
);
assign(["card_label_add"], {
  success: true,
  action: "label_added",
  cardId: "card-1",
  labelId: "label-1",
});
assign(["card_label_remove"], {
  success: true,
  action: "label_removed",
  cardId: "card-1",
  labelId: "label-1",
});
assign(["custom_field_get"], customField);
assign(["custom_field_options"], [customFieldOption]);
assign(["search"], {
  cards: [card],
  boards: [board],
  members: [member],
  organizations: [organization],
});
assign(
  ["search_members"],
  [
    {
      id: "member-1",
      username: "fixture-member",
      fullName: "Fixture Member",
      url: "https://example.org/résumé.pdf",
    },
  ],
);
assign(
  [
    "card_get",
    "card_create",
    "card_update",
    "card_due_date_set",
    "card_position_set",
    "card_cover_set",
    "card_move",
    "card_archive",
  ],
  card,
);
assign(["card_labels"], {
  id: "card-1",
  idLabels: ["label-1"],
  labels: [label],
});
assign(["card_attachments"], [attachment]);
assign(
  ["card_attachment_get", "card_attachment_add_url", "card_attachment_upload"],
  attachment,
);
assign(["card_checklists"], [checklist]);
assign(["card_checklist_create", "card_checklist_update"], checklist);
assign(
  [
    "card_checklist_item_create",
    "card_checklist_item_update",
    "card_checklist_item_set_checked",
    "card_checklist_item_move",
  ],
  checklistItem,
);
assign(["card_checklist_items"], [checklistItem]);
assign(["card_custom_field_items"], [customFieldItem]);
assign(["card_custom_field_set", "card_custom_field_clear"], customFieldItem);
assign(["card_member_add"], {
  success: true,
  action: "member_added",
  cardId: "card-1",
  memberId: "member-1",
});
assign(["card_member_remove"], {
  success: true,
  action: "member_removed",
  cardId: "card-1",
  memberId: "member-1",
});
assign(["card_comment_add", "card_comment_update"], action);

describe("tool output contracts", () => {
  it("defines one successful JSON fixture and an output schema for every public tool", () => {
    const names = allTools.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(toolOutputSchemas).sort()).toEqual([...names].sort());
    expect(Object.keys(successfulFixtures).sort()).toEqual([...names].sort());

    for (const tool of allTools) {
      const fixture = successfulFixtures[tool.name];
      expect(tool.outputSchema.safeParse(fixture).success, tool.name).toBe(
        true,
      );
      const result = asStructuredResult(fixture, tool.outputSchema);
      expect(result.isError, tool.name).toBeUndefined();
      expect(result.structuredContent, tool.name).toEqual(fixture);
      expect(result.content[0]?.text, tool.name).toBe(
        JSON.stringify(fixture, null, 2),
      );
      expect(
        tool.outputSchema.safeParse(
          JSON.parse(result.content[0]?.text ?? "null"),
        ).success,
        tool.name,
      ).toBe(true);
    }
  });

  it("rejects invalid and lossy output without echoing schema issues", () => {
    const schema = z.object({ visible: z.string() });
    const result = asStructuredResult(
      { visible: "ok", privateNestedProperty: "synthetic-sentinel" },
      schema,
    );
    expect(result).toEqual({
      content: [
        { type: "text", text: "Tool returned an invalid or unsafe result." },
      ],
      isError: true,
    });
    expect(JSON.stringify(result)).not.toContain("privateNestedProperty");
    expect(JSON.stringify(result)).not.toContain("synthetic-sentinel");
  });

  it.each([
    ["undefined object member", { value: undefined }],
    ["non-finite numbers", { value: Number.NaN }],
    ["Date instances", { value: new Date("2027-01-01T00:00:00.000Z") }],
    ["BigInt", { value: 1n }],
  ])("rejects %s before JSON can alter it", (_label, value) => {
    const result = asStructuredResult(value, z.json());
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "Tool returned an invalid or unsafe result.",
    );
  });

  it("preserves falsy JSON primitives and ordinary text and links", () => {
    for (const value of [false, 0, "", null]) {
      const result = asStructuredResult(
        value,
        toolOutputSchemas.board_field_get,
      );
      expect(result).toMatchObject({ structuredContent: value });
      expect(result.content[0]?.text).toBe(JSON.stringify(value, null, 2));
    }
    const text =
      "A public card link https://trello.com/c/AbCd1234/fixture and a note.";
    expect(asStructuredResult(text, z.string()).structuredContent).toBe(text);
  });

  it("blocks credentials in values, property names, URLs, and dynamic fields", () => {
    const schema = z.json();
    const secrets = ["short-bearer", "0123456789abcdef0123456789abcdef"];
    const rejected = [
      "embedded 0123456789abcdef0123456789abcdef in text",
      "https://example.com/note?token=private-token",
      "prefix short-bearer suffix",
    ];
    for (const value of rejected)
      expect(
        asStructuredResult(value, schema, { sensitiveValues: secrets }).isError,
      ).toBe(true);
    expect(
      asStructuredResult({ desc: "Authorization: Bearer tiny" }, schema, {
        sensitiveValues: ["tiny"],
      }).isError,
    ).toBe(true);
    expect(
      asStructuredResult("key", z.string(), { sensitiveValues: ["k"] }).isError,
    ).toBeUndefined();
    expect(
      asStructuredResult({ [`prefix-${secrets[1]}-suffix`]: "value" }, schema, {
        sensitiveValues: secrets,
      }).isError,
    ).toBe(true);
    expect(
      asStructuredResult(
        { "upstream note https://example.org/?key=private-key": "value" },
        schema,
        { sensitiveValues: secrets },
      ).isError,
    ).toBe(true);
    expect(
      asStructuredResult({ customField: { token: "nested-token" } }, schema)
        .isError,
    ).toBe(true);
    for (const property of [
      "TRELLO_API_KEY",
      "trelloApiKey",
      "TRELLO_TOKEN",
      "trelloToken",
      "MCP_AUTH_TOKEN",
      "mcpAuthToken",
      "TRELLO_ATTACHMENT_UPLOAD_ROOT",
      "trelloAttachmentUploadRoot",
    ]) {
      expect(
        asStructuredResult({ [property]: "synthetic prior value" }, schema)
          .isError,
      ).toBe(true);
    }
    expect(
      asStructuredResult({ keyboard: "ordinary data" }, schema).isError,
    ).toBeUndefined();
    const attachmentSchema = toolOutputSchemas.card_attachment_get;
    for (const url of [
      "https://example.org/hello world.pdf?token=synthetic-previous-value",
      "https://example.org/callback#token=synthetic-previous-value",
    ]) {
      const value = { ...attachment, url };
      expect(attachmentSchema.safeParse(value).success).toBe(true);
      expect(asStructuredResult(value, attachmentSchema).isError).toBe(true);
    }
    for (const url of [
      "https://example.org/hello world.pdf",
      "https://example.org/docs#token-permissions",
      "https://docs.example.org/guide#token",
      "https://docs.example.org/guide#key",
    ]) {
      expect(
        asStructuredResult({ ...attachment, url }, attachmentSchema).isError,
      ).toBeUndefined();
    }
  });

  it("blocks configured upload paths only at path boundaries", () => {
    const schema = z.json();
    expect(
      asStructuredResult(
        { extension: "private /srv/trello/uploads/card.txt" },
        schema,
        {
          uploadRoot: "/srv/trello/uploads",
        },
      ).isError,
    ).toBe(true);
    expect(
      asStructuredResult(
        { extension: "/srv/trello/uploads-old/public.txt" },
        schema,
        {
          uploadRoot: "/srv/trello/uploads",
        },
      ).isError,
    ).toBeUndefined();
    expect(
      asStructuredResult("https://example.com/path", schema, {
        uploadRoot: "/",
      }).isError,
    ).toBeUndefined();
    expect(
      asStructuredResult(
        { "private /srv/trello/uploads/file.txt": "value" },
        schema,
        {
          uploadRoot: "/srv/trello/uploads",
        },
      ).isError,
    ).toBe(true);
  });

  it("advertises Zod-accepted Trello URL strings without a narrower URI format", () => {
    const schema = toolOutputSchemas.search_members;
    const examples = [
      "https://trello.com/b/abc/日本語",
      "https://example.org/résumé.pdf",
      "https://example.org/hello world.pdf",
    ];
    for (const url of examples) {
      expect(schema.safeParse([{ id: "member-1", url }]).success).toBe(true);
    }
    expect(
      schema.safeParse([{ id: "member-1", url: "not a URL" }]).success,
    ).toBe(false);
    const jsonSchema = z.toJSONSchema(schema, {
      io: "output",
      target: "draft-2020-12",
    });
    expect(JSON.stringify(jsonSchema)).not.toContain("format");
  });

  it("keeps delete and custom-field clear contracts narrow", () => {
    const deleteSchema = toolOutputSchemas.card_delete;
    for (const value of [{}, { _value: null }, { _value: "deleted" }])
      expect(deleteSchema.safeParse(value).success).toBe(true);
    expect(
      deleteSchema.safeParse({ error: "private upstream message" }).success,
    ).toBe(false);
    const setClear = toolOutputSchemas.card_custom_field_set;
    expect(
      setClear.safeParse({ idCustomField: "field-1", value: "INVALID" })
        .success,
    ).toBe(false);
  });

  it("checks projected board preference and label-name fields without union bypasses", () => {
    const schema = toolOutputSchemas.board_field_get;
    for (const value of [
      {
        hideVotes: false,
        permissionLevel: "private",
        futurePreference: "kept",
      },
      { red: "Urgent", blue: "" },
      { _value: null },
      { _value: 0 },
      { _value: "" },
      { _value: false },
    ])
      expect(schema.safeParse(value).success).toBe(true);
    for (const value of [
      { red: false },
      { canInvite: "invalid" },
      { _value: [1, 2] },
      { error: "upstream failure", message: "raw upstream text" },
    ])
      expect(schema.safeParse(value).success).toBe(false);
  });

  it.each([
    { era: "legacy" as const, versionMode: "legacy" as const },
    { era: "modern", versionMode: { pin: "2026-07-28" } as const },
  ])(
    "calls all 77 real handlers over SDK $era with verified output contracts",
    async ({ era, versionMode }) => {
      const uploadRoot = await mkdtemp(
        join(tmpdir(), "trello-output-fixture-"),
      );
      const uploadPath = join(uploadRoot, "safe-attachment.txt");
      await writeFile(uploadPath, "synthetic attachment fixture", "utf8");
      const config = loadConfig({
        TRELLO_API_KEY: "synthetic-key-for-output-tests",
        TRELLO_TOKEN: "synthetic-token-for-output-tests",
        MCP_AUTH_TOKEN: "synthetic-bearer-for-output-tests",
        TRELLO_ATTACHMENT_UPLOAD_ROOT: uploadRoot,
        TRANSPORT: "stdio",
        LOG_LEVEL: "silent",
      });
      const logger = createLogger(config);
      let activeTool = "";
      let responseOverride: { toolName: string; value: unknown } | undefined;
      let lastRequestUrl: URL | undefined;
      const fetcher = vi.fn<typeof fetch>(async (input, init) => {
        lastRequestUrl = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (activeTool === "card_attachment_upload") {
          expect(init?.method).toBe("POST");
          expect(init?.body).toBeInstanceOf(FormData);
          const form = init?.body;
          if (!(form instanceof FormData))
            throw new Error("Expected upload form data.");
          expect(form.get("file")).toBeInstanceOf(Blob);
        }
        const response =
          responseOverride?.toolName === activeTool
            ? responseOverride.value
            : upstreamFixture(activeTool);
        return Response.json(response);
      });
      const trello = new TrelloClient(config, {
        fetcher,
        logger,
        rateLimit: { capacity: 1000, refillIntervalMs: 10_000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
      });
      const client = new Client(
        { name: `output-contract-${era}`, version: "1.0.0" },
        { versionNegotiation: { mode: versionMode } },
      );
      let closeServer: () => Promise<void> = async () => undefined;
      try {
        if (era === "legacy") {
          const app = createServer(config, logger, { trello });
          const [serverTransport, clientTransport] =
            InMemoryTransport.createLinkedPair();
          await app.mcp.connect(serverTransport);
          await client.connect(clientTransport);
          closeServer = () => app.mcp.close();
        } else {
          const handler = createMcpHandler(
            () => createServer(config, logger, { trello }).mcp,
            { legacy: "reject" },
          );
          const transport = new StreamableHTTPClientTransport(
            new URL("http://localhost/mcp"),
            {
              fetch: (url, init) => handler.fetch(new Request(url, init)),
            },
          );
          await client.connect(transport);
          closeServer = () => handler.close();
        }
        expect(client.getProtocolEra()).toBe(era);
        expect(client.getNegotiatedProtocolVersion()).toBe(
          era === "legacy" ? "2025-11-25" : "2026-07-28",
        );
        const listed = await client.listTools();
        const expected = expectedWireDefinitions(
          era === "legacy" ? "legacy" : "modern",
        );
        expect(listed.tools).toEqual(expected);
        expect(listed.tools.map(({ name }) => name)).toEqual(
          allTools.map(({ name }) => name),
        );

        const values: Record<string, unknown> = {
          actionId: "action-1",
          attachmentId: "attachment-1",
          boardId: "board-1",
          brightness: "light",
          cardId: "card-1",
          checkItemId: "check-item-1",
          checked: false,
          checklistId: "checklist-1",
          closed: false,
          color: "blue",
          customFieldId: "field-1",
          date: "2027-01-01T12:00:00.000Z",
          desc: "Fixture description",
          due: "2027-01-01T12:00:00.000Z",
          dueComplete: false,
          field: "prefs",
          fields: "all",
          filePath: uploadPath,
          filter: "all",
          labelId: "label-1",
          listId: "list-1",
          member: true,
          memberFields: "all",
          memberId: "member-1",
          name: "Fixture name",
          number: "0",
          optionId: "option-1",
          page: 0,
          pos: "bottom",
          query: "launch",
          size: "normal",
          sourceChecklistId: "checklist-source-1",
          state: "incomplete",
          text: "Fixture text",
          type: "text",
          url: "https://example.org/hello world.pdf",
          workspaceId: "workspace-1",
        };
        const extras: Record<string, Record<string, unknown>> = {
          auth_whoami: { fields: "id" },
          board_actions: { page: 2, limit: 6 },
          card_checklist_item_update: { name: "Fixture item updated" },
          card_checklist_update: { name: "Fixture checklist updated" },
          card_custom_field_set: { type: "list", optionId: "option-1" },
          card_due_date_set: { due: null },
          card_move: { listId: "list-1" },
          card_update: { closed: false },
          list_update: { closed: false },
          label_update: { name: "Updated fixture label" },
          list_workspaces: { paidAccount: true },
          search: {
            cardsPage: 3,
            includeCardBoard: true,
            includeCardList: true,
            includeCardMembers: true,
            includeBoardOrganization: true,
          },
        };
        for (const tool of allTools) {
          const args = inputForTool(tool, values, extras[tool.name]);
          activeTool = tool.name;
          responseOverride = undefined;
          const result = await client.callTool({
            name: tool.name,
            arguments: args,
          });
          const expectedValue =
            tool.name === "board_field_get"
              ? successfulFixtures[tool.name]
              : tool.outputSchema.parse(successfulFixtures[tool.name]);
          const expectedText = JSON.stringify(expectedValue, null, 2);
          const textBlock = result.content[0];
          if (textBlock?.type !== "text")
            throw new Error(`Missing text result for ${tool.name}.`);
          expect(result.isError, `${era} result ${tool.name}`).toBeFalsy();
          expect(result.content).toEqual([
            { type: "text", text: expectedText },
          ]);
          expect(
            tool.outputSchema.safeParse(JSON.parse(textBlock.text)).success,
            `${era} text schema ${tool.name}`,
          ).toBe(true);
          const listedTool = listed.tools.find(
            ({ name }) => name === tool.name,
          );
          const root = z.toJSONSchema(tool.outputSchema, {
            io: "output",
            target: "draft-2020-12",
          });
          const outputSchemaIsNonObject = root.type !== "object";
          const value = expectedValue;
          const valueIsNonObject =
            typeof value !== "object" || value === null || Array.isArray(value);
          const expectLegacyProjection =
            era === "legacy" && (outputSchemaIsNonObject || valueIsNonObject);
          expect(
            result.structuredContent,
            `${era} structured ${tool.name}`,
          ).toEqual(expectLegacyProjection ? { result: value } : value);
          if (listedTool?.outputSchema === undefined)
            throw new Error(
              `Missing advertised output schema for ${tool.name}.`,
            );
        }
        expect(fetcher).toHaveBeenCalledTimes(allTools.length);

        const boardFieldTool = allTools.find(
          ({ name }) => name === "board_field_get",
        );
        if (!boardFieldTool)
          throw new Error("Missing board_field_get fixture.");
        const boardFieldArgs = inputForTool(boardFieldTool, values);
        const assertWireValue = async (
          toolName: string,
          args: Record<string, unknown>,
          value: unknown,
        ) => {
          const tool = allTools.find(({ name }) => name === toolName);
          if (!tool) throw new Error(`Missing tool fixture for ${toolName}.`);
          const root = z.toJSONSchema(tool.outputSchema, {
            io: "output",
            target: "draft-2020-12",
          });
          activeTool = toolName;
          responseOverride = { toolName, value };
          const result = await client.callTool({
            name: toolName,
            arguments: args,
          });
          expect(result.isError, `${era} edge result ${toolName}`).toBeFalsy();
          expect(result.content).toEqual([
            { type: "text", text: JSON.stringify(value, null, 2) },
          ]);
          expect(result.structuredContent).toEqual(
            era === "legacy" && root.type !== "object"
              ? { result: value }
              : value,
          );
        };
        for (const value of [false, null, 0, ""])
          await assertWireValue("board_field_get", boardFieldArgs, value);

        const listBoardsTool = allTools.find(
          ({ name }) => name === "list_boards",
        );
        if (!listBoardsTool) throw new Error("Missing list_boards fixture.");
        const listBoardsArgs = inputForTool(listBoardsTool, values);
        await assertWireValue("list_boards", listBoardsArgs, []);

        const boardGetTool = allTools.find(({ name }) => name === "board_get");
        if (!boardGetTool) throw new Error("Missing board_get fixture.");
        const projectedBoard = {
          ...board,
          futureOutputField: { retained: true },
        };
        await assertWireValue(
          "board_get",
          inputForTool(boardGetTool, values),
          projectedBoard,
        );

        const boardActionsTool = allTools.find(
          ({ name }) => name === "board_actions",
        );
        if (!boardActionsTool)
          throw new Error("Missing board_actions fixture.");
        await assertWireValue(
          "board_actions",
          inputForTool(boardActionsTool, values, { page: 2, limit: 6 }),
          successfulFixtures.board_actions,
        );
        expect(lastRequestUrl?.searchParams.get("page")).toBe("2");
        expect(lastRequestUrl?.searchParams.get("limit")).toBe("6");

        const customFieldSetTool = allTools.find(
          ({ name }) => name === "card_custom_field_set",
        );
        if (!customFieldSetTool)
          throw new Error("Missing card_custom_field_set fixture.");
        await assertWireValue(
          "card_custom_field_set",
          inputForTool(
            customFieldSetTool,
            values,
            extras.card_custom_field_set,
          ),
          successfulFixtures.card_custom_field_set,
        );

        const labelUpdateTool = allTools.find(
          ({ name }) => name === "label_update",
        );
        if (!labelUpdateTool) throw new Error("Missing label_update fixture.");
        await assertWireValue(
          "label_update",
          inputForTool(labelUpdateTool, values, extras.label_update),
          successfulFixtures.label_update,
        );

        activeTool = "card_delete";
        responseOverride = {
          toolName: "card_delete",
          value: { error: "private synthetic upstream detail" },
        };
        const cardDeleteTool = allTools.find(
          ({ name }) => name === "card_delete",
        );
        if (!cardDeleteTool) throw new Error("Missing card_delete fixture.");
        const malformed = await client.callTool({
          name: "card_delete",
          arguments: inputForTool(cardDeleteTool, values),
        });
        expect(malformed.isError).toBe(true);
        expect(malformed.structuredContent).toBeUndefined();
        expect(malformed.content).toEqual([
          { type: "text", text: "Tool returned an invalid or unsafe result." },
        ]);
        expect(JSON.stringify(malformed)).not.toContain(
          "private synthetic upstream detail",
        );
        expect(fetcher).toHaveBeenCalledTimes(allTools.length + 10);
      } finally {
        await client.close();
        await closeServer();
        await rm(uploadRoot, { recursive: true, force: true });
      }
    },
  );
});

function expectedWireDefinitions(era: "legacy" | "modern") {
  return expectedToolDefinitions(allTools, era);
}

function inputForTool(
  tool: (typeof allTools)[number],
  values: Readonly<Record<string, unknown>>,
  extras: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.inputSchema, {
    io: "input",
    target: "draft-2020-12",
  });
  if (schema.type !== "object" || !schema.properties)
    throw new Error(`Input schema is not an object for ${tool.name}.`);
  const properties = new Set(Object.keys(schema.properties));
  const required = schema.required ?? [];
  const args: Record<string, unknown> = {};
  for (const name of required) {
    if (!Object.hasOwn(values, name))
      throw new Error(`Missing synthetic input value ${tool.name}.${name}.`);
    args[name] = values[name];
  }
  for (const [name, value] of Object.entries(extras)) {
    if (properties.has(name)) args[name] = value;
  }
  const parsed = tool.inputSchema.parse(args);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`Parsed input is not an object for ${tool.name}.`);
  return parsed as Record<string, unknown>;
}

function upstreamFixture(name: string): unknown {
  if (name === "card_label_add" || name === "card_member_add") return {};
  if (name === "custom_field_options")
    return [
      {
        _id: "option-1",
        idCustomField: "field-1",
        value: { text: "Fixture option" },
      },
    ];
  if (name === "board_custom_fields" || name === "custom_field_get") {
    const definition = {
      id: "field-1",
      idModel: "board-1",
      modelType: "board",
      name: "Fixture field",
      type: "list",
      options: [
        {
          _id: "option-1",
          idCustomField: "field-1",
          value: { text: "Fixture option" },
        },
      ],
    };
    return name === "board_custom_fields" ? [definition] : definition;
  }
  if (name === "search")
    return {
      cards: [successfulFixtures.card_get],
      boards: [successfulFixtures.board_get],
      members: [successfulFixtures.member_get],
      organizations: [successfulFixtures.workspace_get],
    };
  if (name === "auth_token_info") return successfulFixtures.auth_token_info;
  return successfulFixtures[name];
}

import { z } from "zod";
import { LimitSchema, PagingInput, pagingQuery } from "../utils/pagination.js";
import { defineTool } from "../utils/tool.js";
import { ActionAuditInput, buildActionAuditQuery } from "./actions.js";
import { trelloAnnotations } from "./annotations.js";
import {
  DEFAULT_BOARD_FIELDS,
  DEFAULT_CARD_COLLECTION_FIELDS,
  DEFAULT_LIST_FIELDS,
  DEFAULT_MEMBER_FIELDS,
  fieldsSchema,
  includeRequiredFields,
} from "./fields.js";
import {
  TrelloActionListSchema,
  TrelloBoardListSchema,
  TrelloBoardMembershipListSchema,
  TrelloBoardSchema,
  TrelloCardListSchema,
  TrelloCustomFieldListSchema,
  TrelloIdSchema,
  TrelloLabelListSchema,
  TrelloListListSchema,
  TrelloMemberListSchema,
} from "./types.js";

const BoardIdInput = z.object({
  boardId: TrelloIdSchema.describe("Trello board id to inspect."),
});

const BoardFieldsInput = z.object({
  fields: fieldsSchema(DEFAULT_BOARD_FIELDS, "board", true),
});

const CreateBoardInput = z.object({
  name: z.string().trim().min(1).describe("Name for the new Trello board."),
  desc: z.string().optional().describe("Optional board description."),
  workspaceId: TrelloIdSchema.optional().describe(
    "Optional Trello workspace/organization id where the board should be created.",
  ),
  permissionLevel: z
    .enum(["private", "org", "public"])
    .default("private")
    .describe(
      "Board visibility to request. Defaults to private; use org only with a workspace id and public only when intentional.",
    ),
});

const ListBoardsInput = z.object({
  filter: z
    .enum([
      "all",
      "closed",
      "members",
      "open",
      "organization",
      "public",
      "starred",
    ])
    .default("open")
    .describe("Which boards to include for the current Trello member."),
  fields: BoardFieldsInput.shape.fields,
});

const BoardFieldInput = BoardIdInput.extend({
  field: z
    .enum([
      "closed",
      "dateLastActivity",
      "desc",
      "idOrganization",
      "labelNames",
      "name",
      "prefs",
      "shortLink",
      "shortUrl",
      "subscribed",
      "url",
    ])
    .describe(
      "Single board field to read. Use prefs for common board preferences and labelNames for board label names.",
    ),
});

const BoardActionsInput = BoardIdInput.merge(ActionAuditInput);

const BoardListsInput = BoardIdInput.extend({
  filter: z
    .enum(["all", "closed", "none", "open"])
    .default("open")
    .describe("Which lists to include from the board."),
  fields: fieldsSchema(DEFAULT_LIST_FIELDS, "list", true),
});

const BoardCardsInput = BoardIdInput.extend({
  filter: z
    .enum(["all", "closed", "none", "open", "visible"])
    .default("open")
    .describe("Which cards to include from the board."),
  fields: fieldsSchema(DEFAULT_CARD_COLLECTION_FIELDS, "card", true),
  limit: PagingInput.shape.limit,
  since: PagingInput.shape.since,
  before: PagingInput.shape.before,
});

const BoardMembersInput = BoardIdInput.extend({
  fields: fieldsSchema(DEFAULT_MEMBER_FIELDS, "member"),
});

const BoardMembershipsInput = BoardIdInput.extend({
  filter: z
    .enum(["admins", "all", "none", "normal"])
    .default("all")
    .describe("Which board memberships to include."),
  member: z
    .boolean()
    .default(true)
    .describe("Whether to include basic member profile details."),
  memberFields: z
    .string()
    .default(DEFAULT_MEMBER_FIELDS)
    .describe("Comma-separated Trello member fields when member is true."),
});

const BoardLabelsInput = BoardIdInput.extend({
  limit: LimitSchema,
  fields: fieldsSchema("name,color,uses", "label"),
});

export const boardTools = [
  defineTool({
    name: "list_boards",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use first when the user has not provided a board, list, card id, or Trello URL; returns boards visible to the authenticated Trello member.",
    inputSchema: ListBoardsInput,
    handler: async ({ filter, fields }, { trello }) =>
      trello.request("/members/me/boards", TrelloBoardListSchema, {
        query: { filter, fields: includeRequiredFields(fields, ["name"]) },
        resourceType: "member boards",
        resourceId: "me",
      }),
  }),
  defineTool({
    name: "board_create",
    annotations: trelloAnnotations.additive,
    description:
      "Use when creating a new Trello board. Creates boards as private by default, can place them in a workspace with workspaceId, and only supports explicit private, workspace, or public visibility.",
    inputSchema: CreateBoardInput,
    handler: async ({ name, desc, workspaceId, permissionLevel }, { trello }) =>
      trello.request("/boards", TrelloBoardSchema, {
        method: "POST",
        query: {
          name,
          ...(desc !== undefined ? { desc } : {}),
          ...(workspaceId !== undefined ? { idOrganization: workspaceId } : {}),
          prefs_permissionLevel: permissionLevel,
        },
        resourceType: "board creation",
        resourceId: name,
      }),
  }),
  defineTool({
    name: "board_get",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need board details, common board preferences, or label names for a known Trello board before listing or summarizing it.",
    inputSchema: BoardIdInput.merge(BoardFieldsInput),
    handler: async ({ boardId, fields }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}`,
        TrelloBoardSchema,
        {
          query: { fields: includeRequiredFields(fields, ["name"]) },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_field_get",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need one specific board field, such as prefs, labelNames, subscribed, name, description, or URL.",
    inputSchema: BoardFieldInput,
    handler: async ({ boardId, field }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/${encodeURIComponent(field)}`,
        z.unknown(),
        {
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_actions",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when auditing recent activity or comments across a board; use filter, limit, page, since, before, and fields to keep large histories bounded.",
    inputSchema: BoardActionsInput,
    handler: async ({ boardId, ...input }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/actions`,
        TrelloActionListSchema,
        {
          query: buildActionAuditQuery(input),
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_lists",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need the lists on a known Trello board so you can find the right list id before listing or creating cards.",
    inputSchema: BoardListsInput,
    handler: async ({ boardId, filter, fields }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/lists`,
        TrelloListListSchema,
        {
          query: { filter, fields: includeRequiredFields(fields, ["name"]) },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_cards",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need cards across all lists on a known Trello board for personal planning, review, or summarization.",
    inputSchema: BoardCardsInput,
    handler: async (
      { boardId, filter, fields, limit, since, before },
      { trello },
    ) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/cards`,
        TrelloCardListSchema,
        {
          query: {
            filter,
            fields: includeRequiredFields(fields, ["name"]),
            ...pagingQuery({ limit, since, before }),
          },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),

  defineTool({
    name: "board_custom_fields",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when inspecting custom field definitions on a known Trello board, including dropdown/list options when Trello returns them.",
    inputSchema: BoardIdInput,
    handler: async ({ boardId }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/customFields`,
        TrelloCustomFieldListSchema,
        {
          resourceType: "board custom fields",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_labels",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when discovering labels available on a board before creating or updating cards with labels.",
    inputSchema: BoardLabelsInput,
    handler: async ({ boardId, limit, fields }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/labels`,
        TrelloLabelListSchema,
        {
          query: { limit, fields },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_members",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need the members who can access a known Trello board before assigning cards or reviewing collaboration; requires token visibility of private boards.",
    inputSchema: BoardMembersInput,
    handler: async ({ boardId, fields }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/members`,
        TrelloMemberListSchema,
        {
          query: { fields },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
  defineTool({
    name: "board_memberships",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need board membership records, member roles, or permission context for a known Trello board; use the admins filter when checking board-admin-only operations.",
    inputSchema: BoardMembershipsInput,
    handler: async ({ boardId, filter, member, memberFields }, { trello }) =>
      trello.request(
        `/boards/${encodeURIComponent(boardId)}/memberships`,
        TrelloBoardMembershipListSchema,
        {
          query: {
            filter,
            member,
            ...(member ? { member_fields: memberFields } : {}),
          },
          resourceType: "board",
          resourceId: boardId,
        },
      ),
  }),
];

import { z } from "zod";
import { defineTool } from "../utils/tool.js";
import { ActionAuditInput, buildActionAuditQuery } from "./actions.js";
import { trelloAnnotations } from "./annotations.js";
import {
  DEFAULT_LIST_FIELDS,
  fieldsSchema,
  includeRequiredFields,
} from "./fields.js";
import {
  TrelloActionListSchema,
  TrelloIdSchema,
  TrelloListSchema,
} from "./types.js";

const ListIdInput = z.object({
  listId: TrelloIdSchema.describe("Trello list id to read or update."),
});

const ListFieldsInput = z.object({
  fields: fieldsSchema(DEFAULT_LIST_FIELDS, "list", true),
});

const ListPositionInput = z
  .union([z.literal("top"), z.literal("bottom"), z.number()])
  .optional()
  .describe("Position for the list on its board.");

const CreateListInput = z.object({
  boardId: TrelloIdSchema.describe(
    "Board id where the new Trello list should be created.",
  ),
  name: z.string().min(1).describe("Human-readable list name."),
  pos: ListPositionInput.default("bottom").describe(
    "Position for the list on its board.",
  ),
});

const UpdateListInput = ListIdInput.extend({
  name: z.string().min(1).optional().describe("New list name."),
  closed: z
    .boolean()
    .optional()
    .describe("Set true to archive the list; false to unarchive it."),
  pos: ListPositionInput,
});

const ListActionsInput = ListIdInput.merge(ActionAuditInput);

export const listTools = [
  defineTool({
    name: "list_get",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when you need metadata for a known Trello list before creating cards in it or changing it.",
    inputSchema: ListIdInput.merge(ListFieldsInput),
    handler: async ({ listId, fields }, { trello }) =>
      trello.request(listPath(listId), TrelloListSchema, {
        query: { fields: includeRequiredFields(fields, ["name"]) },
        resourceType: "list",
        resourceId: listId,
      }),
  }),
  defineTool({
    name: "list_create",
    annotations: trelloAnnotations.additive,
    description: "Use when creating a new Trello list on an existing board.",
    inputSchema: CreateListInput,
    handler: async ({ boardId, ...input }, { trello }) =>
      trello.request("/lists", TrelloListSchema, {
        method: "POST",
        query: { idBoard: boardId, ...input },
        resourceType: "board",
        resourceId: boardId,
      }),
  }),
  defineTool({
    name: "list_update",
    // Trello resolves relative positions against current board order.
    annotations: trelloAnnotations.nonIdempotentDestructive,
    description:
      "Use when renaming a Trello list, changing its position, or setting its archive state.",
    inputSchema: UpdateListInput,
    handler: async ({ listId, ...input }, { trello }) =>
      trello.request(listPath(listId), TrelloListSchema, {
        method: "PUT",
        query: input,
        resourceType: "list",
        resourceId: listId,
      }),
  }),
  defineTool({
    name: "list_archive",
    annotations: trelloAnnotations.idempotentDestructive,
    description:
      "Use when archiving or unarchiving a Trello list while keeping its cards recoverable.",
    inputSchema: ListIdInput.extend({
      closed: z
        .boolean()
        .default(true)
        .describe("True archives the list; false restores it."),
    }),
    handler: async ({ listId, closed }, { trello }) =>
      trello.request(`${listPath(listId)}/closed`, TrelloListSchema, {
        method: "PUT",
        query: { value: closed },
        resourceType: "list",
        resourceId: listId,
      }),
  }),
  defineTool({
    name: "list_move_to_board",
    // Moving also transfers the cards. Same-board replay is unspecified.
    annotations: trelloAnnotations.nonIdempotentDestructive,
    description:
      "Move an existing list and its cards to another board, changing who can access them. Use list_update to reorder within the current board.",
    inputSchema: ListIdInput.extend({
      boardId: TrelloIdSchema.describe("Destination board id."),
    }),
    handler: async ({ listId, boardId }, { trello }) =>
      trello.request(`${listPath(listId)}/idBoard`, TrelloListSchema, {
        method: "PUT",
        query: { value: boardId },
        resourceType: "list",
        resourceId: listId,
      }),
  }),
  defineTool({
    name: "list_actions",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when auditing recent activity or comments for a list; use filter, limit, page, since, before, and fields to keep large histories bounded.",
    inputSchema: ListActionsInput,
    handler: async ({ listId, ...input }, { trello }) =>
      trello.request(`${listPath(listId)}/actions`, TrelloActionListSchema, {
        query: buildActionAuditQuery(input),
        resourceType: "list",
        resourceId: listId,
      }),
  }),
];

function listPath(listId: string): string {
  return `/lists/${encodeURIComponent(listId)}`;
}

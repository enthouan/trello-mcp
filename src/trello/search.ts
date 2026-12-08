import { z } from "zod";
import { defineTool } from "../utils/tool.js";
import { trelloAnnotations } from "./annotations.js";
import { fieldsSchema, includeRequiredFields } from "./fields.js";
import {
  TrelloIdSchema,
  TrelloSearchMemberListSchema,
  TrelloSearchResultsSchema,
} from "./types.js";

const DEFAULT_SEARCH_CARD_FIELDS =
  "name,closed,idBoard,idList,url,shortUrl,due,dateLastActivity";
const DEFAULT_SEARCH_BOARD_FIELDS =
  "name,closed,idOrganization,url,shortUrl,dateLastActivity";
const DEFAULT_SEARCH_MEMBER_FIELDS = "username,fullName,initials,url";
const DEFAULT_SEARCH_ORGANIZATION_FIELDS = "name,displayName,url,website";

const SearchLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(1000)
  .default(10)
  .describe("Maximum number of Trello search results to return.");

const SearchCardsPageSchema = z
  .number()
  .int()
  .min(0)
  .max(100)
  .default(0)
  .describe("Zero-based result page for card search results.");

const SearchMembersLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(20)
  .default(8)
  .describe(
    "Maximum number of Trello members to return; Trello caps this at 20.",
  );

const SearchQueryInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(16384)
    .describe(
      "Trello search text, trimmed and sent directly to Trello. For search, use Trello operators such as is:open; for search_members, use a member name or username.",
    ),
});

const SearchModelTypeSchema = z.enum([
  "cards",
  "boards",
  "members",
  "organizations",
]);

const BoardScopeSchema = z.union([
  z.literal("mine"),
  z.array(TrelloIdSchema).min(1),
]);

const SearchInput = SearchQueryInput.extend({
  modelTypes: z
    .array(SearchModelTypeSchema)
    .min(1)
    .default(["cards", "boards"])
    .describe(
      "Trello object types to search; use organizations for Trello workspaces.",
    ),
  boardIds: BoardScopeSchema.optional().describe(
    "Use mine to search the current member's boards, or provide one or more board ids.",
  ),
  organizationIds: z
    .array(TrelloIdSchema)
    .min(1)
    .optional()
    .describe("Optional workspace ids to scope search results."),
  cardIds: z
    .array(TrelloIdSchema)
    .min(1)
    .optional()
    .describe("Optional card ids to scope search results."),
  cardFields: fieldsSchema(
    DEFAULT_SEARCH_CARD_FIELDS,
    "card search result",
    true,
  ),
  boardFields: fieldsSchema(
    DEFAULT_SEARCH_BOARD_FIELDS,
    "board search result",
    true,
  ),
  memberFields: fieldsSchema(
    DEFAULT_SEARCH_MEMBER_FIELDS,
    "member search result",
  ),
  organizationFields: fieldsSchema(
    DEFAULT_SEARCH_ORGANIZATION_FIELDS,
    "workspace search result",
    true,
  ),
  cardsLimit: SearchLimitSchema,
  boardsLimit: SearchLimitSchema,
  membersLimit: SearchLimitSchema,
  organizationsLimit: SearchLimitSchema,
  cardsPage: SearchCardsPageSchema,
  partial: z
    .boolean()
    .default(false)
    .describe("Whether to match query word prefixes in Trello search."),
  includeCardBoard: z
    .boolean()
    .default(false)
    .describe("Whether to include parent board objects with card results."),
  includeCardList: z
    .boolean()
    .default(false)
    .describe("Whether to include parent list objects with card results."),
  includeCardMembers: z
    .boolean()
    .default(false)
    .describe("Whether to include member objects with card results."),
  includeBoardOrganization: z
    .boolean()
    .default(false)
    .describe(
      "Whether to include parent workspace objects with board results.",
    ),
});

const SearchMembersInput = SearchQueryInput.extend({
  limit: SearchMembersLimitSchema,
  boardId: TrelloIdSchema.optional().describe(
    "Optional board id to scope member search.",
  ),
  organizationId: TrelloIdSchema.optional().describe(
    "Optional workspace id to scope member search.",
  ),
  onlyOrgMembers: z
    .boolean()
    .default(false)
    .describe("Whether to restrict results to workspace members."),
});

function memberSearchResource(input: {
  boardId: string | undefined;
  organizationId: string | undefined;
  query: string;
}): { resourceType: string; resourceId: string } {
  if (input.boardId) {
    return {
      resourceType: "board-scoped member search",
      resourceId: input.boardId,
    };
  }
  if (input.organizationId) {
    return {
      resourceType: "organization-scoped member search",
      resourceId: input.organizationId,
    };
  }
  return { resourceType: "member search", resourceId: input.query };
}

function joinedIds(ids: "mine" | string[] | undefined): string | undefined {
  if (ids === undefined || ids === "mine") {
    return ids;
  }

  return ids.join(",");
}

export const searchTools = [
  defineTool({
    name: "search",
    annotations: trelloAnnotations.readOnly,
    description:
      "Search Trello and return grouped cards, boards, members, and workspaces visible to the token. Defaults to cards and boards; scope and limit results, and use cardsPage for card pagination. Use search_members for a focused member lookup.",
    inputSchema: SearchInput,
    handler: async (
      {
        query,
        modelTypes,
        boardIds,
        organizationIds,
        cardIds,
        cardFields,
        boardFields,
        memberFields,
        organizationFields,
        cardsLimit,
        boardsLimit,
        membersLimit,
        organizationsLimit,
        cardsPage,
        partial,
        includeCardBoard,
        includeCardList,
        includeCardMembers,
        includeBoardOrganization,
      },
      { trello },
    ) =>
      trello.request("/search", TrelloSearchResultsSchema, {
        query: {
          query,
          modelTypes: modelTypes.join(","),
          idBoards: joinedIds(boardIds),
          idOrganizations: joinedIds(organizationIds),
          idCards: joinedIds(cardIds),
          card_fields: includeRequiredFields(cardFields, [
            "name",
            "idBoard",
            "idList",
          ]),
          cards_limit: cardsLimit,
          cards_page: cardsPage,
          board_fields: includeRequiredFields(boardFields, [
            "name",
            "idOrganization",
          ]),
          boards_limit: boardsLimit,
          organization_fields: includeRequiredFields(organizationFields, [
            "name",
            "displayName",
          ]),
          organizations_limit: organizationsLimit,
          member_fields: includeRequiredFields(memberFields, [
            "username",
            "fullName",
          ]),
          members_limit: membersLimit,
          ...(partial ? { partial } : {}),
          ...(includeCardBoard ? { card_board: true } : {}),
          ...(includeCardList ? { card_list: true } : {}),
          ...(includeCardMembers ? { card_members: true } : {}),
          ...(includeBoardOrganization ? { board_organization: true } : {}),
        },
        resourceType: "search",
        resourceId: query,
      }),
  }),
  defineTool({
    name: "search_members",
    annotations: trelloAnnotations.readOnly,
    description:
      "Use when looking up Trello members by name or username, optionally scoped to a board or workspace; scoped searches require token access to that board or workspace.",
    inputSchema: SearchMembersInput,
    handler: async (
      { query, limit, boardId, organizationId, onlyOrgMembers },
      { trello },
    ) => {
      const resource = memberSearchResource({ boardId, organizationId, query });
      return trello.request("/search/members/", TrelloSearchMemberListSchema, {
        query: {
          query,
          limit,
          idBoard: boardId,
          idOrganization: organizationId,
          ...(onlyOrgMembers ? { onlyOrgMembers } : {}),
        },
        ...resource,
      });
    },
  }),
];

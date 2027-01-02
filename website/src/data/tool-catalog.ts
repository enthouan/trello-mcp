import { z } from "zod";
import { describeToolBehavior } from "../../../docs/tool-behavior.js";
import { describeToolInputs } from "../../../docs/tool-inputs.js";
import { allTools } from "../../../src/trello/tools.js";

type CatalogToolMetadata = readonly [name: string, result: string];

type CategoryDefinition = {
  category: string;
  description: string;
  example: string;
  label: string;
  tools: readonly CatalogToolMetadata[];
};

const categoryDefinitions = [
  {
    category: "credentials",
    label: "Credential diagnostics",
    description:
      "Confirm the configured account and inspect token metadata before doing real work.",
    example:
      "Tell me which Trello account this server uses and show the token permissions. Do not make changes.",
    tools: [
      ["auth_whoami", "Authenticated member ID and requested profile fields"],
      [
        "auth_token_info",
        "Token and member IDs, plus requested expiry and permissions",
      ],
    ],
  },
  {
    category: "boards",
    label: "Boards",
    description:
      "Discover boards and inspect their lists, cards, fields, labels, members, and recent activity.",
    example:
      "List the boards I can access, then show the open lists on the board I choose. Do not make changes.",
    tools: [
      ["list_boards", "Array of visible boards with IDs and names"],
      ["board_create", "New board with its ID and name"],
      ["board_get", "Board ID, name and requested fields"],
      ["board_field_get", "Value of the selected board field"],
      [
        "board_actions",
        "Array of board activity records for the requested page",
      ],
      ["board_lists", "Array of matching lists with IDs and names"],
      ["board_cards", "Page of cards with IDs, names and requested fields"],
      [
        "board_custom_fields",
        "Array of board field definitions with IDs and types",
      ],
      ["board_labels", "Array of board labels with IDs and requested fields"],
      ["board_members", "Array of board members with selected profile fields"],
      [
        "board_memberships",
        "Array of membership records, optionally including members",
      ],
    ],
  },
  {
    category: "workspaces",
    label: "Workspaces",
    description:
      "Find Trello workspaces and inspect their metadata, boards, members, and activity.",
    example:
      "List my Trello workspaces and summarize the boards in the workspace I choose. Do not make changes.",
    tools: [
      [
        "list_workspaces",
        "Array of visible workspaces with IDs and requested fields",
      ],
      ["workspace_get", "Workspace ID and requested metadata"],
      [
        "workspace_boards",
        "Array of matching workspace boards with IDs and names",
      ],
      [
        "workspace_members",
        "Array of workspace members matching the role filter",
      ],
      ["workspace_actions", "Page of activity records for the workspace"],
    ],
  },
  {
    category: "members",
    label: "Members",
    description:
      "Inspect Trello member profiles and the boards, cards, and workspaces visible for them.",
    example:
      "Using this Trello member username or id, list the cards assigned to that member. Do not make changes.",
    tools: [
      ["member_get", "Member ID and requested profile fields"],
      ["member_boards", "Array of the member’s matching boards"],
      ["member_cards", "Array of matching cards assigned to the member"],
      ["member_workspaces", "Array of the member’s matching workspaces"],
    ],
  },
  {
    category: "lists",
    label: "Lists",
    description:
      "Inspect, create, rename, move, archive, and review cards or activity within lists.",
    example:
      "Show the cards in the Doing list, ordered as Trello returns them. Do not make changes.",
    tools: [
      ["list_get", "List ID, name and requested fields"],
      ["list_create", "New list with its ID and name"],
      ["list_update", "Updated list with its ID and name"],
      ["list_archive", "List after changing its archive state"],
      ["list_move_to_board", "List after the move to the destination board"],
      ["list_actions", "Page of activity records for the list"],
      [
        "list_cards",
        "Array of matching cards with IDs, names and selected fields",
      ],
    ],
  },
  {
    category: "cards",
    label: "Cards",
    description:
      "Read, create, update, move, archive, cover, label, or permanently delete individual cards.",
    example:
      "Show me the current details of this card and its board and list. Do not make changes.",
    tools: [
      ["card_get", "Card ID, name and requested details"],
      ["card_board", "Parent board with its ID and name"],
      ["card_list", "Current list with its ID and name"],
      ["card_create", "New card with its ID and name"],
      ["card_update", "Updated card with its ID and name"],
      [
        "card_due_date_set",
        "Card after changing its due date or completion state",
      ],
      ["card_position_set", "Card after repositioning in its list"],
      ["card_cover_set", "Card after the cover change"],
      ["card_label_create_and_add", "New board label with its ID"],
      ["card_delete", "Deletion response with an optional _value"],
      ["card_move", "Card after the move to its destination list"],
      ["card_archive", "Card after changing its archive state"],
    ],
  },
  {
    category: "attachments",
    label: "Attachments",
    description:
      "Inspect card attachments, add public URLs, upload allowed local files, or remove attachments.",
    example:
      "List the attachments on this card and include their names and URLs. Do not make changes.",
    tools: [
      ["card_attachments", "Array of attachment IDs and metadata"],
      ["card_attachment_get", "Attachment ID and available metadata"],
      ["card_attachment_add_url", "URL attachment with its new ID"],
      ["card_attachment_upload", "Uploaded attachment with its new ID"],
      [
        "card_attachment_delete",
        "Attachment deletion response with an optional _value",
      ],
    ],
  },
  {
    category: "checklists",
    label: "Checklists",
    description:
      "Manage card checklists and checklist items, including text, state, ownership, dates, and position.",
    example:
      "Show every checklist and incomplete checklist item on this card. Do not make changes.",
    tools: [
      ["card_checklists", "Array of checklists and any included items"],
      ["card_checklist_create", "New checklist with its ID and name"],
      ["card_checklist_update", "Updated checklist with its ID and name"],
      [
        "card_checklist_delete",
        "Checklist deletion response with an optional _value",
      ],
      ["card_checklist_item_create", "New checklist item with its ID and name"],
      [
        "card_checklist_items",
        "Array of items matching the checklist state filter",
      ],
      ["card_checklist_item_update", "Updated item with its ID and name"],
      [
        "card_checklist_item_set_checked",
        "Checklist item after the state change",
      ],
      ["card_checklist_item_move", "Item in the destination checklist"],
      [
        "card_checklist_item_delete",
        "Item deletion response with an optional _value",
      ],
    ],
  },
  {
    category: "custom-fields",
    label: "Custom fields",
    description:
      "Inspect custom field definitions and options, then read, set, or clear card values.",
    example:
      "Using this custom field id, show its definition and options, then show the custom field values on this card. Do not make changes.",
    tools: [
      [
        "card_custom_field_items",
        "Array of field IDs with values or selected option IDs",
      ],
      ["card_custom_field_set", "Saved field item or Trello’s acknowledgement"],
      [
        "card_custom_field_clear",
        "Cleared field item or Trello’s acknowledgement",
      ],
      [
        "custom_field_get",
        "Field definition with its ID, type and any options",
      ],
      ["custom_field_options", "Array of available options and their IDs"],
    ],
  },
  {
    category: "card-members",
    label: "Card members",
    description:
      "Review card assignments and explicitly assign or unassign Trello members.",
    example:
      "List the members assigned to this card and show their usernames. Do not make changes.",
    tools: [
      ["card_members", "Array of assigned members with selected fields"],
      ["card_member_add", "Success, member_added action, cardId and memberId"],
      [
        "card_member_remove",
        "Success, member_removed action, cardId and memberId",
      ],
    ],
  },
  {
    category: "comments-activity",
    label: "Comments and card activity",
    description:
      "Review card history and add, edit, or permanently delete individual comments.",
    example:
      "Show the latest activity and comments on this card. Do not make changes.",
    tools: [
      ["card_comment_add", "New comment action with its ID"],
      ["card_comment_update", "Edited comment action with its ID"],
      [
        "card_comment_delete",
        "Comment deletion response with an optional _value",
      ],
      ["card_actions", "Page of activity records for the card"],
    ],
  },
  {
    category: "labels",
    label: "Labels",
    description:
      "Inspect board or card labels, maintain reusable labels, and apply or remove them from cards.",
    example:
      "Using this label id, show its details and list the labels currently applied to this card. Do not make changes.",
    tools: [
      ["card_labels", "Card ID with any returned label IDs and label details"],
      ["label_get", "Label ID and available board, name and color details"],
      ["label_create", "New board label with its ID"],
      ["label_update", "Updated board label with its ID"],
      ["label_delete", "Board label deletion response with an optional _value"],
      ["card_label_add", "Success, label_added action, cardId and labelId"],
      [
        "card_label_remove",
        "Success, label_removed action, cardId and labelId",
      ],
    ],
  },
  {
    category: "search",
    label: "Search",
    description:
      "Search cards, boards, members, and workspaces with explicit scopes, fields, and result limits.",
    example:
      "Search for cards mentioning launch and return at most ten matches. Do not make changes.",
    tools: [
      [
        "search",
        "Separate arrays for cards, boards, members and organizations",
      ],
      ["search_members", "Array of matching member profiles with IDs"],
    ],
  },
] as const satisfies readonly CategoryDefinition[];

const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]));

function outputSchemaRootTypes(tool: (typeof allTools)[number]): string {
  const schema = z.toJSONSchema(tool.outputSchema, {
    io: "output",
    target: "draft-2020-12",
  });
  const branches = schema.anyOf ?? schema.oneOf ?? [schema];
  const types = branches.flatMap((branch) => {
    if (typeof branch === "boolean" || branch.type === undefined) return [];
    return Array.isArray(branch.type) ? branch.type : [branch.type];
  });
  return [...new Set(types)].join(" or ") || "JSON value";
}
const configuredNames = categoryDefinitions.flatMap(({ tools }) =>
  tools.map(([name]) => name),
);
const configuredNameSet = new Set<string>(configuredNames);

if (toolsByName.size !== allTools.length) {
  throw new Error("Duplicate name in the registered tool inventory.");
}

if (
  new Set(categoryDefinitions.map(({ category }) => category)).size !==
  categoryDefinitions.length
) {
  throw new Error("Duplicate tool category anchor.");
}

if (configuredNameSet.size !== configuredNames.length) {
  throw new Error("Tool catalog assigns at least one tool to multiple groups.");
}

const missingNames = allTools
  .map(({ name }) => name)
  .filter((name) => !configuredNameSet.has(name));
const unknownNames = configuredNames.filter((name) => !toolsByName.has(name));

if (missingNames.length > 0 || unknownNames.length > 0) {
  throw new Error(
    `Tool catalog grouping drifted from allTools. Missing: ${missingNames.join(", ") || "none"}. Unknown: ${unknownNames.join(", ") || "none"}.`,
  );
}

function toolScope(
  readOnly: boolean,
  toolName: string,
  inputNames: readonly string[],
): string {
  if (!readOnly) return "Trello mutation";
  if (toolName.startsWith("search")) return "caller-bounded search";
  if (
    inputNames.some((name) =>
      ["before", "limit", "page", "since"].includes(name),
    )
  ) {
    return "caller-bounded collection";
  }
  return "single resource or visible collection";
}

export const CATEGORY_ENTRIES = categoryDefinitions.map(
  ({ tools, ...category }) => ({
    ...category,
    tools: tools.map(([name, result]) => {
      const tool = toolsByName.get(name);
      if (!tool) throw new Error(`Unknown tool catalog entry: ${name}`);
      const inputs = describeToolInputs(tool);

      return {
        behavior: describeToolBehavior(tool.annotations),
        category: category.category,
        description: tool.description,
        inputs,
        name,
        outputSchemaRootTypes: outputSchemaRootTypes(tool),
        result,
        scope: toolScope(
          tool.annotations.readOnlyHint,
          name,
          inputs.map((input) => input.name),
        ),
      };
    }),
  }),
);

export const TOOL_COUNT = allTools.length;
export const CATEGORY_COUNT = CATEGORY_ENTRIES.length;

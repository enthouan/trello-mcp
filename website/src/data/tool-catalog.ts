import { describeToolBehavior } from "../../../docs/tool-behavior.js";
import { allTools } from "../../../src/trello/tools.js";

type CatalogToolMetadata = readonly [name: string, result: string];

type CategoryDefinition = {
  category: string;
  description: string;
  example: string;
  label: string;
  tools: readonly CatalogToolMetadata[];
};

type InputSchema = {
  description?: string;
  safeParse(value: unknown): { success: boolean };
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
      ["auth_whoami", "authenticated member object"],
      ["auth_token_info", "configured token metadata"],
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
      ["list_boards", "board array"],
      ["board_create", "created board object"],
      ["board_get", "board object"],
      ["board_field_get", "selected board field"],
      ["board_actions", "action array"],
      ["board_lists", "list array"],
      ["board_cards", "card array"],
      ["board_custom_fields", "custom field array"],
      ["board_labels", "label array"],
      ["board_members", "member array"],
      ["board_memberships", "membership array"],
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
      ["list_workspaces", "workspace array"],
      ["workspace_get", "workspace object"],
      ["workspace_boards", "board array"],
      ["workspace_members", "member array"],
      ["workspace_actions", "action array"],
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
      ["member_get", "member object"],
      ["member_boards", "board array"],
      ["member_cards", "card array"],
      ["member_workspaces", "workspace array"],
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
      ["list_get", "list object"],
      ["list_create", "created list object"],
      ["list_update", "updated list object"],
      ["list_archive", "updated list object"],
      ["list_move_to_board", "moved list object"],
      ["list_actions", "action array"],
      ["list_cards", "card array"],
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
      ["card_get", "card object"],
      ["card_board", "board object"],
      ["card_list", "list object"],
      ["card_create", "created card object"],
      ["card_update", "updated card object"],
      ["card_due_date_set", "updated card object"],
      ["card_position_set", "updated card object"],
      ["card_cover_set", "updated card object"],
      ["card_label_create_and_add", "created label object"],
      ["card_delete", "validated deletion response"],
      ["card_move", "moved card object"],
      ["card_archive", "updated card object"],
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
      ["card_attachments", "attachment array"],
      ["card_attachment_get", "attachment object"],
      ["card_attachment_add_url", "created attachment object"],
      ["card_attachment_upload", "uploaded attachment object"],
      ["card_attachment_delete", "validated deletion response"],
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
      ["card_checklists", "checklist array"],
      ["card_checklist_create", "created checklist object"],
      ["card_checklist_update", "updated checklist object"],
      ["card_checklist_delete", "validated deletion response"],
      ["card_checklist_item_create", "created checklist item object"],
      ["card_checklist_items", "checklist item array"],
      ["card_checklist_item_update", "updated checklist item object"],
      ["card_checklist_item_set_checked", "updated checklist item object"],
      ["card_checklist_item_move", "moved checklist item object"],
      ["card_checklist_item_delete", "validated deletion response"],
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
      ["card_custom_field_items", "custom field item array"],
      ["card_custom_field_set", "custom field item result"],
      ["card_custom_field_clear", "custom field clear result"],
      ["custom_field_get", "custom field object"],
      ["custom_field_options", "custom field option array"],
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
      ["card_members", "member array"],
      ["card_member_add", "assignment confirmation"],
      ["card_member_remove", "unassignment confirmation"],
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
      ["card_comment_add", "created comment action"],
      ["card_comment_update", "updated comment action"],
      ["card_comment_delete", "validated deletion response"],
      ["card_actions", "action array"],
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
      ["card_labels", "card label object"],
      ["label_get", "label object"],
      ["label_create", "created label object"],
      ["label_update", "updated label object"],
      ["label_delete", "validated deletion response"],
      ["card_label_add", "label assignment confirmation"],
      ["card_label_remove", "label removal confirmation"],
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
      ["search", "grouped search result object"],
      ["search_members", "member array"],
    ],
  },
] as const satisfies readonly CategoryDefinition[];

const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]));
const configuredNames = categoryDefinitions.flatMap(({ tools }) =>
  tools.map(([name]) => name),
);
const configuredNameSet = new Set<string>(configuredNames);
const runtimeNameSet = new Set<string>(allTools.map(({ name }) => name));

if (configuredNameSet.size !== configuredNames.length) {
  throw new Error("Tool catalog assigns at least one tool to multiple groups.");
}

const missingNames = allTools
  .map(({ name }) => name)
  .filter((name) => !configuredNameSet.has(name));
const unknownNames = configuredNames.filter(
  (name) => !runtimeNameSet.has(name),
);

if (missingNames.length > 0 || unknownNames.length > 0) {
  throw new Error(
    `Tool catalog grouping drifted from allTools. Missing: ${missingNames.join(", ") || "none"}. Unknown: ${unknownNames.join(", ") || "none"}.`,
  );
}

function toolInputs(toolName: string) {
  const tool = toolsByName.get(toolName);
  if (!tool) throw new Error(`Unknown tool catalog entry: ${toolName}`);
  if (!("shape" in tool.inputSchema)) {
    throw new Error(`Tool input schema is not an object: ${toolName}`);
  }

  return Object.entries(
    tool.inputSchema.shape as Record<string, InputSchema>,
  ).map(([name, schema]) => {
    const description = schema.description?.trim();
    if (!description) {
      throw new Error(`Missing input description: ${toolName}.${name}`);
    }

    return {
      name,
      description,
      required: !schema.safeParse(undefined).success,
    };
  });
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
      const inputs = toolInputs(name);

      return {
        behavior: describeToolBehavior(tool.annotations),
        category: category.category,
        description: tool.description,
        inputs,
        name,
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

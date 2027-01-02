import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  CLIENT_SETUPS,
  type ClientSetup,
  INSTALL_METHODS,
  VERIFY_EXAMPLE,
} from "../../../docs/setup-recipes.js";
import { describeToolBehavior } from "../../../docs/tool-behavior.js";
import { expectedToolDefinitions } from "../../../scripts/lib/mcp-discovery.js";
import { TrelloClient } from "../../../src/trello/client.js";
import { allTools } from "../../../src/trello/tools.js";
import { createLogger } from "../../../src/utils/logger.js";
import {
  CATEGORY_COUNT,
  CATEGORY_ENTRIES,
  TOOL_COUNT,
} from "../../src/data/tool-catalog.js";
import {
  CATALOG_CATEGORY_COUNT,
  CATALOG_PREVIEW_CATEGORIES,
  CLIENT_ICON_SOURCES,
} from "../support/site.js";
import {
  anchorHrefs,
  attribute,
  elements,
  findById,
  normalizedText,
  normalizedVisibleText,
  readDist,
  readRoute,
  required,
} from "./html.js";

describe("runtime-backed tool catalog", () => {
  it("covers every registered tool exactly once with described inputs", () => {
    const catalogTools = CATEGORY_ENTRIES.flatMap(({ tools }) => tools);
    const runtimeTools = new Map(allTools.map((tool) => [tool.name, tool]));
    const discovery = new Map(
      expectedToolDefinitions(allTools).map(({ name, inputSchema }) => [
        name,
        inputSchema,
      ]),
    );
    const runtimeNames = [...runtimeTools.keys()].sort();
    const catalogNames = catalogTools.map(({ name }) => name).sort();

    expect(TOOL_COUNT).toBe(77);
    expect(CATEGORY_COUNT).toBe(CATALOG_CATEGORY_COUNT);
    expect(catalogTools).toHaveLength(TOOL_COUNT);
    expect(new Set(catalogNames).size).toBe(TOOL_COUNT);
    expect(catalogNames).toEqual(runtimeNames);
    for (const category of CATEGORY_ENTRIES) {
      expect(category.category).not.toBe("");
      expect(category.label).not.toBe("");
      expect(category.description).not.toBe("");
      expect(category.example).not.toBe("");
      for (const tool of category.tools) {
        expect(tool.description).not.toBe("");
        expect(tool.result).not.toBe("");
        expect(tool.outputSchemaRootTypes).not.toBe("");
        expect(tool.scope).not.toBe("");
        const runtime = required(runtimeTools.get(tool.name), tool.name);
        expect(tool.behavior).toEqual(
          describeToolBehavior(runtime.annotations),
        );
        if (!runtime.annotations.readOnlyHint) {
          expect(tool.scope).toBe("Trello mutation");
        }
        const schema = required(discovery.get(tool.name), tool.name);
        expect(tool.inputs.map(({ name }) => name)).toEqual(
          Object.keys(schema.properties ?? {}),
        );
        for (const input of tool.inputs) {
          expect(input.description).not.toBe("");
          expect(input.type).not.toBe("");
          expect(input.required).toBe(
            schema.required?.includes(input.name) ?? false,
          );
          const definition = schema.properties?.[input.name];
          const fallback =
            definition &&
            typeof definition === "object" &&
            "default" in definition
              ? definition.default
              : undefined;
          expect(input.defaultValue).toBe(JSON.stringify(fallback));
        }
      }
    }
  });

  it("describes bounds, literal choices, nullable inputs and defaults without raw schemas", () => {
    const entries = CATEGORY_ENTRIES.flatMap(({ tools }) => tools);
    const field = (name: string, input: string) =>
      required(
        entries
          .find((tool) => tool.name === name)
          ?.inputs.find((item) => item.name === input),
        `${name}.${input}`,
      );

    expect(field("card_create", "listId")).toMatchObject({
      type: "non-empty string",
      required: true,
    });
    expect(field("card_create", "pos")).toMatchObject({
      type: '"top" or "bottom" or number',
      required: false,
      defaultValue: '"bottom"',
    });
    expect(field("card_update", "due").type).toBe("string (date-time) or null");
    expect(field("card_attachment_add_url", "url").type).toBe("string (uri)");
    expect(field("board_create", "permissionLevel")).toMatchObject({
      type: "string (one of private, org, public)",
      defaultValue: '"private"',
    });
    expect(field("search", "query").type).toBe("string (1–16384 characters)");
    expect(field("search", "modelTypes")).toMatchObject({
      type: "array (minimum 1) · each item is a string (one of cards, boards, members, organizations)",
      defaultValue: '["cards","boards"]',
    });
    expect(field("board_actions", "member").defaultValue).toBe("false");
    expect(field("board_actions", "page")).toMatchObject({
      type: "integer (minimum 0)",
      defaultValue: "0",
    });
    expect(field("search_members", "limit")).toMatchObject({
      type: "integer (1–20)",
      defaultValue: "8",
    });
  });

  it.each([
    {
      name: "list_boards",
      input: {},
      response: [{ id: "b", name: "Planning" }],
      expected: [{ id: "b", name: "Planning" }],
      summary: "Array of visible boards with IDs and names",
    },
    {
      name: "card_create",
      input: { listId: "l", name: "Review" },
      response: { id: "c", name: "Review" },
      expected: { id: "c", name: "Review" },
      summary: "New card with its ID and name",
    },
    {
      name: "card_labels",
      input: { cardId: "c" },
      response: {
        id: "c",
        idLabels: ["l"],
        labels: [{ id: "l", name: "Open" }],
      },
      expected: {
        id: "c",
        idLabels: ["l"],
        labels: [{ id: "l", name: "Open" }],
      },
      summary: "Card ID with any returned label IDs and label details",
    },
    {
      name: "card_label_add",
      input: { cardId: "c", labelId: "l" },
      response: ["l"],
      expected: {
        success: true,
        action: "label_added",
        cardId: "c",
        labelId: "l",
      },
      summary: "Success, label_added action, cardId and labelId",
    },
    {
      name: "card_member_remove",
      input: { cardId: "c", memberId: "m" },
      response: [],
      expected: {
        success: true,
        action: "member_removed",
        cardId: "c",
        memberId: "m",
      },
      summary: "Success, member_removed action, cardId and memberId",
    },
    {
      name: "card_delete",
      input: { cardId: "c" },
      response: [],
      expected: { _value: null },
      summary: "Deletion response with an optional _value",
    },
    {
      name: "search",
      input: { query: "Review" },
      response: { cards: [{ id: "c", name: "Review" }] },
      expected: {
        cards: [{ id: "c", name: "Review" }],
        boards: [],
        members: [],
        organizations: [],
      },
      summary: "Separate arrays for cards, boards, members and organizations",
    },
  ])(
    "checks the $name summary against an offline handler result",
    async ({ name, input, response, expected, summary }) => {
      const runtime = required(
        allTools.find((tool) => tool.name === name),
        name,
      );
      const catalog = CATEGORY_ENTRIES.flatMap(({ tools }) => tools);
      const trello = new TrelloClient(
        { TRELLO_API_KEY: "fixture", TRELLO_TOKEN: "fixture" },
        { fetcher: async () => Response.json(response) },
      );
      const result = await runtime.handler(runtime.inputSchema.parse(input), {
        trello,
        logger: createLogger({ LOG_LEVEL: "silent" }),
        requestId: "catalog",
      });
      expect(result).toEqual(expected);
      expect(catalog.find((tool) => tool.name === name)?.result).toBe(summary);
    },
  );

  it("renders every category, card, behavior, and input into static HTML", async () => {
    const page = await readRoute("/reference/tools/");
    const readme = await readFile(
      new URL("../../../README.md", import.meta.url),
      "utf8",
    );
    const rows = readme.split("\n");
    const catalog = elements(
      page.document,
      (element) => attribute(element, "data-tool-catalog") !== undefined,
    );
    const groups = elements(
      page.document,
      (element) => attribute(element, "data-tool-group") !== undefined,
    );
    const cards = elements(
      page.document,
      (element) => attribute(element, "data-tool-card") !== undefined,
    );

    expect(catalog).toHaveLength(1);
    const catalogRoot = required(catalog[0], "tool catalog root");
    expect(attribute(catalogRoot, "data-tool-count")).toBe(String(TOOL_COUNT));
    expect(groups).toHaveLength(CATEGORY_COUNT);
    expect(cards).toHaveLength(TOOL_COUNT);

    for (const category of CATEGORY_ENTRIES) {
      const group = required(
        groups.find(
          (candidate) =>
            attribute(candidate, "aria-labelledby") ===
            `tool-group-${category.category}`,
        ),
        `${category.category} tool group`,
      );
      const groupCards = elements(
        group,
        (element) => attribute(element, "data-tool-card") !== undefined,
      );
      expect(groupCards).toHaveLength(category.tools.length);
      expect(normalizedText(group)).toContain(category.label);
      expect(normalizedText(group)).toContain("Example prompt:");

      for (const tool of category.tools) {
        const card = required(
          groupCards.find(
            (candidate) => attribute(candidate, "data-tool-name") === tool.name,
          ),
          `${tool.name} tool card`,
        );
        expect(findById(page.document, tool.name)).toHaveLength(1);
        expect(attribute(card, "id")).toBe(tool.name);
        expect(anchorHrefs(card)).toContain(`#${tool.name}`);
        expect(attribute(card, "data-category")).toBe(category.category);
        expect(attribute(card, "data-behavior")).toBe(tool.behavior.kind);
        const behavior = required(
          elements(
            card,
            (element) => attribute(element, "aria-label") === "Tool behavior",
          )[0],
          `behavior label for ${tool.name}`,
        );
        const { label, repeat } = tool.behavior;
        expect(normalizedVisibleText(behavior)).toBe(
          repeat ? `${label} ${repeat}` : label,
        );
        const row = rows.find((line) =>
          line.startsWith(`| \`${tool.name}\` |`),
        );
        const cell = repeat ? `${label} · ${repeat}` : label;
        expect(row?.endsWith(` | ${cell} |`), tool.name).toBe(true);
        expect(normalizedText(card)).toContain(tool.description);
        expect(normalizedText(card)).toContain(tool.result);
        expect(normalizedText(card)).toContain(tool.outputSchemaRootTypes);
        const details = required(
          elements(card, (element) => element.tagName === "details")[0],
          tool.name,
        );
        const fields = elements(
          details,
          (element) => element.tagName === "div",
        );
        expect(fields).toHaveLength(tool.inputs.length);
        for (const [index, input] of tool.inputs.entries()) {
          const text = normalizedText(required(fields[index], input.name));
          expect(text).toContain(input.name);
          expect(text).toContain(input.description);
          expect(text).toContain(input.type);
          if (input.defaultValue !== undefined)
            expect(text).toContain(input.defaultValue);
          expect(text).toContain(input.required ? "Required" : "Optional");
        }
      }
    }

    const cardCreate = required(
      cards.find(
        (candidate) => attribute(candidate, "data-tool-name") === "card_create",
      ),
      "card_create tool card",
    );
    expect(normalizedText(cardCreate)).toContain("2 required, 5 optional");
    expect(normalizedText(cardCreate)).toContain(
      "Destination list id where the new card should be created.",
    );
    const checklistUpdate = required(
      cards.find(
        (candidate) =>
          attribute(candidate, "data-tool-name") === "card_checklist_update",
      ),
      "card_checklist_update tool card",
    );
    expect(normalizedText(checklistUpdate)).toContain(
      "Provide at least one of name or pos.",
    );
    const legend = normalizedVisibleText(page.document);
    expect(legend).toContain(
      "Every tool interacts with Trello, including server-local uploads.",
    );
    expect(legend).toContain("approval and retry policy for every tool.");
  });

  it("keeps the homepage preview derived from canonical categories", async () => {
    const page = await readRoute("/");
    const preview = elements(
      page.document,
      (element) => attribute(element, "data-catalog-preview") !== undefined,
    );
    expect(preview).toHaveLength(1);
    const previewRoot = required(preview[0], "homepage catalog preview");
    expect(attribute(previewRoot, "data-tool-count")).toBe(String(TOOL_COUNT));
    expect(attribute(previewRoot, "data-category-count")).toBe(
      String(CATEGORY_COUNT),
    );

    for (const [
      category,
      label,
      count,
      toolNames,
    ] of CATALOG_PREVIEW_CATEGORIES) {
      const row = elements(
        previewRoot,
        (element) =>
          attribute(element, "data-catalog-preview-row") !== undefined &&
          attribute(element, "data-category") === category,
      );
      expect(row).toHaveLength(1);
      const rowRoot = required(row[0], `${category} preview row`);
      expect(normalizedText(rowRoot)).toContain(label);
      expect(normalizedText(rowRoot)).toContain(String(count));
      for (const toolName of toolNames)
        expect(normalizedText(rowRoot)).toContain(toolName);
      expect(anchorHrefs(rowRoot)).toContain(
        `/reference/tools/#tool-group-${category}`,
      );
    }
  });
});

describe("client and installation recipe correspondence", () => {
  it("renders shared client recipes in the quick setup and detailed guide", async () => {
    const quick = await readRoute("/getting-started/");
    const detailed = await readRoute("/getting-started/clients/");
    const quickText = normalizedVisibleText(quick.document);
    const detailedText = normalizedVisibleText(detailed.document);
    const clientSetupRoot = elements(
      quick.document,
      (element) => attribute(element, "data-client-setups") !== undefined,
    );
    expect(clientSetupRoot).toHaveLength(1);

    for (const client of CLIENT_SETUPS as readonly ClientSetup[]) {
      const headingId = client.key === "vscode" ? "vs-code" : client.key;
      expect(findById(detailed.document, headingId)).toHaveLength(1);
      expect(quickText).toContain(client.label);
      expect(quickText).toContain(client.description);
      expect(quickText).toContain(client.configLocation);
      expect(detailedText).toContain(client.documentation.heading);
      expect(anchorHrefs(detailed.document)).toContain(client.docsUrl);
      for (const marker of ["TRANSPORT", "trello"]) {
        expect(client.code).toContain(marker);
        expect(quickText).toContain(marker);
        expect(detailedText).toContain(marker);
      }
      if (client.http) {
        expect(client.http.code).toContain("http://127.0.0.1:3000/mcp");
        expect(detailedText).toContain("http://127.0.0.1:3000/mcp");
      } else {
        expect(client.httpUnavailableNote).toBeDefined();
        expect(detailedText).toContain(client.httpUnavailableNote ?? "");
      }
    }
    expect(quick.source.match(/aria-labelledby="no-script-/g)).toHaveLength(
      CLIENT_SETUPS.length,
    );
  });

  it("renders every install method from shared setup data", async () => {
    const page = await readRoute("/getting-started/");
    const text = normalizedText(page.document);
    for (const method of INSTALL_METHODS) {
      expect(text).toContain(method.label);
      expect(text).toContain(method.title);
      expect(anchorHrefs(page.document)).toContain(`/${method.href}`);
      for (const marker of method.key === "stdio"
        ? ["TRANSPORT", "stdio", "/absolute/path/to/trello-mcp/dist/index.js"]
        : ["127.0.0.1", "docker compose"]) {
        expect(method.code).toContain(marker);
        expect(text).toContain(marker);
      }
    }
    expect(JSON.parse(VERIFY_EXAMPLE)).toEqual({
      id: "member-id",
      username: "your-username",
      fullName: "Your Name",
    });
  });

  it("keeps client icons package-generated and mapped to semantic keys", async () => {
    const css = await readDist("client-icons.css");
    for (const [name, [prefix, iconName]] of Object.entries(
      CLIENT_ICON_SOURCES,
    )) {
      expect(css).toContain(`/* ${name}: ${prefix} ${iconName} */`);
      expect(css).toContain(`--client-icon-${name}:`);
    }
    expect(css.match(/data:image\/svg\+xml/g)).toHaveLength(6);
    expect(css).not.toContain("/client-icons/");
  });
});

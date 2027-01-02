import { readFileSync } from "node:fs";
import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Config } from "./config.js";
import { TrelloClient } from "./trello/client.js";
import type { Logger } from "./utils/logger.js";
import { registerTool, type ToolDefinition } from "./utils/tool.js";

const PackageJsonSchema = z.object({
  version: z.string().min(1),
});

export const serverInfo = {
  name: "trello-mcp",
  version: PackageJsonSchema.parse(
    JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ),
  ).version,
};

export type AppServer = {
  mcp: McpServer;
  tools: ToolDefinition[];
};

type CreateServerOptions = {
  trello?: TrelloClient;
  onToolCallStart?: () => () => void;
};

export function createTrelloClient(
  config: Config,
  logger: Logger,
): TrelloClient {
  return new TrelloClient(config, {
    logger,
    rateLimit: {
      capacity: config.TRELLO_RATE_LIMIT_CAPACITY,
      refillIntervalMs: config.TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS,
    },
    retry: {
      maxAttempts: config.TRELLO_RETRY_MAX_ATTEMPTS,
      baseDelayMs: config.TRELLO_RETRY_BASE_DELAY_MS,
      maxDelayMs: config.TRELLO_RETRY_MAX_DELAY_MS,
    },
  });
}

export function createServer(
  config: Config,
  logger: Logger,
  options: CreateServerOptions = {},
): AppServer {
  const mcp = new McpServer(serverInfo, {
    capabilities: { tools: {} },
    cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } },
  });
  const trello = options.trello ?? createTrelloClient(config, logger);
  const tools = config.tools;
  const names = new Set(tools.map(({ name }) => name));

  // This public SDK middleware runs after protocol-envelope validation and
  // before tools/call input validation or dispatch. Keep unknown and excluded
  // tools indistinguishable at the JSON-RPC layer in both protocol eras.
  mcp.server.use("tools/call", async (request, context, next) => {
    const params = request.params as Record<string, unknown> | undefined;
    const name = params?.name;
    if (typeof name === "string" && !names.has(name)) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "Tool not found",
      );
    }
    const finish = options.onToolCallStart?.();
    try {
      return await next(request, context);
    } finally {
      finish?.();
    }
  });

  for (const tool of tools) {
    registerTool(mcp, tool, {
      trello,
      logger,
      sensitiveValues: [
        config.TRELLO_API_KEY,
        config.TRELLO_TOKEN,
        config.MCP_AUTH_TOKEN,
      ].filter((value): value is string => value !== undefined),
      ...(config.TRELLO_ATTACHMENT_UPLOAD_ROOT
        ? { uploadRoot: config.TRELLO_ATTACHMENT_UPLOAD_ROOT }
        : {}),
    });
  }

  return { mcp, tools };
}

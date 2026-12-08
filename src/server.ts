import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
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

class ToolCatalogServer extends McpServer {
  private readonly names: Set<string>;

  constructor(tools: ToolDefinition[]) {
    super(serverInfo, { capabilities: { tools: {} } });
    this.names = new Set(tools.map(({ name }) => name));
  }

  override connect(transport: Transport): Promise<void> {
    // Check names before the SDK converts handler exceptions into tool results.
    // Install the guard in start(), after connect wires the protocol callbacks
    // and before the underlying transport can deliver its first message.
    const guarded: Transport = {
      onclose: transport.onclose,
      onerror: transport.onerror,
      onmessage: transport.onmessage,
      get sessionId() {
        return transport.sessionId;
      },
      setProtocolVersion: transport.setProtocolVersion?.bind(transport),
      send: (message, options) => transport.send(message, options),
      close: () => transport.close(),
      start: () => {
        transport.onclose = guarded.onclose;
        transport.onerror = guarded.onerror;
        transport.onmessage = (message, extra) => {
          if (
            "id" in message &&
            "method" in message &&
            message.method === "tools/call" &&
            typeof message.params?.name === "string" &&
            !this.names.has(message.params.name)
          ) {
            void transport
              .send({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                  code: ErrorCode.InvalidParams,
                  message: "Tool not found",
                },
              })
              .catch((error: Error) => transport.onerror?.(error));
            return;
          }
          guarded.onmessage?.(message, extra);
        };
        return transport.start();
      },
    };
    return super.connect(guarded);
  }
}

export type AppServer = {
  mcp: McpServer;
  tools: ToolDefinition[];
};

type CreateServerOptions = {
  trello?: TrelloClient;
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
  const mcp = new ToolCatalogServer(config.tools);
  const trello = options.trello ?? createTrelloClient(config, logger);
  const tools = config.tools;

  for (const tool of tools) {
    registerTool(mcp, tool, { trello, logger });
  }

  return { mcp, tools };
}

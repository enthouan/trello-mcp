import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  toWebRequest,
} from "@modelcontextprotocol/node";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  createMcpHandler,
  isInitializeRequest,
  isLegacyRequest,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { ZodError } from "zod";
import { type Config, configurationIssues, loadConfig } from "./config.js";
import { handleHealth, rejectNonMcpPath, writeJson } from "./health.js";
import { authorizeHttpMcpRequest } from "./http-auth.js";
import { createServer, createTrelloClient, serverInfo } from "./server.js";
import { createLogger, createStartupLogger } from "./utils/logger.js";

const MAX_REQUEST_BODY_SIZE = 4 * 1024 * 1024;
const SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;
const SHUTDOWN_CLOSE_TIMEOUT_MS = 2_000;
const DUPLICATE_SENSITIVE_HEADERS = new Set([
  "host",
  "origin",
  "authorization",
  "content-type",
  "content-length",
  "transfer-encoding",
  "mcp-protocol-version",
  "mcp-session-id",
  "mcp-method",
  "mcp-name",
]);

function logReady(config: Config): void {
  const tools = config.tools.map(({ name }) => name).sort();
  const record = {
    event: "server_ready",
    server: serverInfo.name,
    version: serverInfo.version,
    transport: config.TRANSPORT,
    tool_count: tools.length,
    tools,
  };
  const logger = createStartupLogger(config.LOG_LEVEL);
  if (tools.length === 0) logger.warn(record);
  else logger.info(record);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);

  if (config.TRANSPORT === "stdio") {
    const trello = createTrelloClient(config, logger);
    let activeCalls = 0;
    const handle = serveStdio(
      () =>
        createServer(config, logger, {
          trello,
          onToolCallStart: () => {
            activeCalls += 1;
            return () => {
              activeCalls -= 1;
            };
          },
        }).mcp,
      {
        onerror: safeTransportError(logger, "stdio"),
      },
    );
    process.stdin.resume();
    logReady(config);
    setupShutdown(async () => {
      process.stdin.pause();
      const drained = await waitForDrain(
        () => activeCalls,
        SHUTDOWN_DRAIN_TIMEOUT_MS,
      );
      if (!drained) {
        logger.warn(
          { activeToolCalls: activeCalls },
          "stdio shutdown drain timed out",
        );
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      await flushStdout(SHUTDOWN_CLOSE_TIMEOUT_MS);
      await closeWithin(handle.close(), SHUTDOWN_CLOSE_TIMEOUT_MS);
    }, logger);
    return;
  }

  const sessions = new Map<string, HttpSession>();
  const trello = createTrelloClient(config, logger);
  const modern = createMcpHandler(
    () => createServer(config, logger, { trello }).mcp,
    {
      legacy: "reject",
      maxRequestBodySize: MAX_REQUEST_BODY_SIZE,
      onerror: safeTransportError(logger, "modern HTTP"),
    },
  );
  const modernNode = toNodeHandler(modern, {
    maxRequestBodySize: MAX_REQUEST_BODY_SIZE,
    onerror: safeTransportError(logger, "modern HTTP adapter"),
  });
  let accepting = true;
  let ordinaryInFlight = 0;

  const httpServer = createHttpServer((req, res) => {
    void (async () => {
      if (handleHealth(req, res, { ready: accepting, config })) return;
      if (rejectNonMcpPath(req, res)) return;
      if (hasDuplicateSensitiveHeader(req)) {
        writeJson(res, 400, { error: "invalid request headers" });
        return;
      }
      if (!authorizeHttpMcpRequest(config, req, res)) return;
      if (!accepting) {
        writeJson(res, 503, { error: "server shutting down" });
        return;
      }

      ordinaryInFlight += 1;
      let ordinaryRequest = true;
      try {
        await handleMcpRequest(
          {
            config,
            logger,
            sessions,
            trello,
            modernNode,
            markLegacyStream: () => {
              if (ordinaryRequest) {
                ordinaryRequest = false;
                ordinaryInFlight -= 1;
              }
            },
          },
          req,
          res,
        );
      } catch (error) {
        if (
          error instanceof Error &&
          error.name === "RequestBodyTooLargeError"
        ) {
          writeJson(
            res,
            413,
            { error: "request body too large" },
            { connection: "close" },
          );
          return;
        }
        logger.error(
          { errorType: error instanceof Error ? error.name : "UnknownError" },
          "unhandled HTTP transport error",
        );
        if (!res.headersSent)
          writeJson(res, 500, { error: "internal server error" });
        else if (!res.destroyed) res.end();
      } finally {
        if (ordinaryRequest) ordinaryInFlight -= 1;
      }
    })();
  });

  await once(httpServer.listen(config.PORT, config.HOST), "listening");
  logReady(config);

  setupShutdown(async () => {
    accepting = false;
    const closed = new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
    httpServer.closeIdleConnections();

    const drained = await waitForDrain(
      () => ordinaryInFlight,
      SHUTDOWN_DRAIN_TIMEOUT_MS,
    );
    if (!drained) {
      logger.warn(
        { activeHttpRequests: ordinaryInFlight },
        "HTTP shutdown drain timed out",
      );
    }
    try {
      await Promise.all([
        closeWithin(modern.close(), SHUTDOWN_CLOSE_TIMEOUT_MS),
        ...[...sessions.values()].map(({ app, transport }) =>
          closeWithin(
            (async () => {
              await transport.close();
              await app.mcp.close();
            })(),
            SHUTDOWN_CLOSE_TIMEOUT_MS,
          ),
        ),
      ]);
    } finally {
      sessions.clear();
      httpServer.closeAllConnections();
      await closeWithin(closed, SHUTDOWN_CLOSE_TIMEOUT_MS);
    }
  }, logger);
}

type HttpSession = {
  app: ReturnType<typeof createServer>;
  transport: NodeStreamableHTTPServerTransport;
};

type HttpContext = {
  config: Config;
  logger: ReturnType<typeof createLogger>;
  sessions: Map<string, HttpSession>;
  trello: ReturnType<typeof createTrelloClient>;
  modernNode: ReturnType<typeof toNodeHandler>;
  markLegacyStream: () => void;
};

async function handleMcpRequest(
  context: HttpContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const method = req.method?.toUpperCase();
  if (method !== "POST" && method !== "GET" && method !== "DELETE") {
    writeJson(
      res,
      405,
      { error: "method not allowed" },
      { allow: "GET, POST, DELETE" },
    );
    return;
  }
  if (method === "POST") {
    const contentType = req.headers["content-type"];
    if (
      typeof contentType !== "string" ||
      !/^application\/json(?:\s*;|\s*$)/i.test(contentType)
    ) {
      writeJson(res, 415, { error: "content type must be application/json" });
      return;
    }
  }

  const webRequest = await toWebRequest(
    req as Parameters<typeof toWebRequest>[0],
    undefined,
    {
      maxRequestBodySize: MAX_REQUEST_BODY_SIZE,
    },
  );
  let parsedBody: unknown;
  if (method === "POST") {
    try {
      parsedBody = (await webRequest.json()) as unknown;
    } catch (error) {
      if (error instanceof Error && error.name === "RequestBodyTooLargeError")
        throw error;
      writeJson(res, 400, { error: "invalid JSON request body" });
      return;
    }
  }

  const legacy = await isLegacyRequest(webRequest, parsedBody, {
    maxRequestBodySize: MAX_REQUEST_BODY_SIZE,
  });
  if (!legacy || hasModernOnlyRoutingMetadata(req, parsedBody)) {
    await context.modernNode(
      req as Parameters<typeof context.modernNode>[0],
      res,
      parsedBody,
    );
    return;
  }

  const sessionId = readSessionId(req);
  const session = sessionId ? context.sessions.get(sessionId) : undefined;
  if (session) {
    if (method === "GET") context.markLegacyStream();
    await session.transport.handleRequest(req, res, parsedBody);
    return;
  }
  if (sessionId) {
    writeJson(res, 404, { error: "MCP session not found" });
    return;
  }
  if (!isInitializeRequest(parsedBody)) {
    writeJson(res, 400, { error: "Mcp-Session-Id header is required" });
    return;
  }

  const nextSession = await createHttpSession(context);
  try {
    await nextSession.transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    await nextSession.transport.close();
    await nextSession.app.mcp.close();
    throw error;
  }
  if (!nextSession.transport.sessionId) {
    await nextSession.transport.close();
    await nextSession.app.mcp.close();
  }
}

function hasModernOnlyRoutingMetadata(
  req: IncomingMessage,
  body: unknown,
): boolean {
  if (
    req.headers["mcp-method"] !== undefined ||
    req.headers["mcp-name"] !== undefined
  )
    return true;

  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (typeof message !== "object" || message === null) return false;
    if ("method" in message && message.method === "server/discover")
      return true;
    if (
      !("params" in message) ||
      typeof message.params !== "object" ||
      message.params === null
    )
      return false;
    if (
      !("_meta" in message.params) ||
      typeof message.params._meta !== "object" ||
      message.params._meta === null
    )
      return false;
    return [
      PROTOCOL_VERSION_META_KEY,
      CLIENT_INFO_META_KEY,
      CLIENT_CAPABILITIES_META_KEY,
    ].some((key) => Object.hasOwn(message.params._meta, key));
  });
}

async function createHttpSession(context: HttpContext): Promise<HttpSession> {
  const app = createServer(context.config, context.logger, {
    trello: context.trello,
  });
  let session: HttpSession | undefined;
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    onsessioninitialized: async (sessionId) => {
      if (session) context.sessions.set(sessionId, session);
    },
    onsessionclosed: async (sessionId) => {
      context.sessions.delete(sessionId);
    },
  });
  session = { app, transport };
  transport.onclose = () => {
    if (transport.sessionId) context.sessions.delete(transport.sessionId);
  };
  transport.onerror = (error) => {
    context.logger.warn(
      { errorType: error.name },
      "legacy HTTP transport reported an error",
    );
  };
  try {
    await app.mcp.connect(transport);
    return session;
  } catch (error) {
    await transport.close();
    await app.mcp.close();
    throw error;
  }
}

function readSessionId(req: IncomingMessage): string | undefined {
  const value = req.headers["mcp-session-id"];
  return typeof value === "string" ? value : undefined;
}

function hasDuplicateSensitiveHeader(req: IncomingMessage): boolean {
  return Object.entries(req.headersDistinct).some(
    ([name, values]) =>
      DUPLICATE_SENSITIVE_HEADERS.has(name) && (values?.length ?? 0) > 1,
  );
}

function safeTransportError(
  logger: ReturnType<typeof createLogger>,
  label: string,
): (error: Error) => void {
  return (error) => {
    logger.warn(
      { errorType: error.name },
      `${label} transport reported an error`,
    );
  };
}

async function waitForDrain(
  inFlight: () => number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (inFlight() > 0 && Date.now() < deadline) await delay(25);
  return inFlight() === 0;
}

async function closeWithin(
  operation: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      operation.then(() => undefined),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("shutdown operation timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function flushStdout(timeoutMs: number): Promise<void> {
  await closeWithin(
    new Promise<void>((resolve, reject) => {
      process.stdout.write("", (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    }),
    timeoutMs,
  );
}

function setupShutdown(
  close: () => Promise<void>,
  logger: ReturnType<typeof createLogger>,
): void {
  let closing = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, "shutdown requested");
    close()
      .then(() => {
        logger.info("shutdown complete");
        process.exit(0);
      })
      .catch((error: unknown) => {
        logger.error(
          { errorType: error instanceof Error ? error.name : "UnknownError" },
          "shutdown failed",
        );
        process.exit(1);
      });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const fallbackLogger = createStartupLogger("error");
    const issues =
      error instanceof ZodError
        ? configurationIssues(error, process.env)
        : undefined;
    if (issues?.length) {
      fallbackLogger.error(
        { event: "configuration_error", issues },
        "invalid configuration",
      );
    } else {
      fallbackLogger.error(
        {
          errorType: error instanceof Error ? error.name : "UnknownError",
          code:
            error instanceof Error &&
            "code" in error &&
            typeof error.code === "string"
              ? error.code
              : undefined,
        },
        "fatal startup error",
      );
    }
    process.exit(1);
  });
}

import { isDeepStrictEqual } from "node:util";
import type {
  McpServer,
  ServerContext,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { TrelloClient } from "../trello/client.js";
import { outputSchemaForTool } from "../trello/output-schemas.js";
import { toAppError, toMcpError } from "./errors.js";
import type { Logger } from "./logger.js";

export type ToolContext = {
  trello: TrelloClient;
  logger: Logger;
  requestId: string;
};

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
};

export type ExplicitToolAnnotations = Readonly<
  ToolAnnotations & {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  }
>;

export type ToolDefinition<TSchema extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  annotations: ExplicitToolAnnotations;
  inputSchema: TSchema;
  outputSchema: z.ZodType;
  handler: (input: z.infer<TSchema>, context: ToolContext) => Promise<unknown>;
};

export type DefinedTool<
  TName extends string,
  TSchema extends z.ZodType,
> = ToolDefinition<TSchema> & {
  name: TName;
};

export function defineTool<
  const TName extends string,
  TSchema extends z.ZodType,
>(
  definition: Omit<DefinedTool<TName, TSchema>, "outputSchema"> & {
    outputSchema?: z.ZodType;
  },
): DefinedTool<TName, TSchema> {
  return {
    ...definition,
    outputSchema:
      definition.outputSchema ?? outputSchemaForTool(definition.name),
  };
}

type ResultSafetyContext = {
  sensitiveValues?: readonly string[];
  uploadRoot?: string;
};
type ToolRegistrationContext = Omit<ToolContext, "requestId"> &
  ResultSafetyContext;
const SAFE_RESULT_ERROR = "Tool returned an invalid or unsafe result.";
const SENSITIVE_PROPERTY_NAMES = new Set([
  "accesstoken",
  "apikey",
  "authorization",
  "credential",
  "credentials",
  "filepath",
  "localpath",
  "privatepath",
  "serverpath",
  "token",
  "uploadpath",
  "trelloapikey",
  "trellotoken",
  "mcpauthtoken",
  "trelloattachmentuploadroot",
]);

export function asStructuredResult(
  value: unknown,
  outputSchema: z.ZodType,
  context: ResultSafetyContext = {},
): ToolResult {
  let text: string;
  let structuredContent: unknown;
  try {
    const serialized = JSON.stringify(value, null, 2);
    if (serialized === undefined) return invalidResult();
    text = serialized;
    structuredContent = JSON.parse(serialized);
  } catch {
    return invalidResult();
  }

  // Reject values whose text representation silently changed during JSON
  // serialization, such as undefined properties, Date instances, NaN, and
  // custom toJSON objects.
  if (!isDeepStrictEqual(value, structuredContent)) return invalidResult();
  if (containsSensitiveOutput(structuredContent, context))
    return invalidResult();
  try {
    const parsed = outputSchema.safeParse(structuredContent);
    if (!parsed.success || !isDeepStrictEqual(parsed.data, structuredContent))
      return invalidResult();
  } catch {
    return invalidResult();
  }

  return { content: [{ type: "text", text }], structuredContent };
}

function invalidResult(): ToolResult {
  return {
    content: [{ type: "text", text: SAFE_RESULT_ERROR }],
    isError: true,
  };
}

function containsSensitiveOutput(
  value: unknown,
  context: ResultSafetyContext,
  depth = 0,
): boolean {
  if (depth > 100) return true;
  if (typeof value === "string") {
    for (const secret of context.sensitiveValues ?? []) {
      if (!secret) continue;
      const encoded = encodeURIComponent(secret);
      if (value === secret || value === encoded) return true;
      if (
        secret.length >= 8 &&
        (value.includes(secret) || value.includes(encoded))
      )
        return true;
      if (
        secret.length < 8 &&
        (containsDelimitedValue(value, secret) ||
          containsDelimitedValue(value, encoded))
      )
        return true;
    }
    if (
      context.uploadRoot &&
      containsConfiguredUploadPath(value, context.uploadRoot)
    )
      return true;
    return hasCredentialUrl(value);
  }
  if (Array.isArray(value))
    return value.some((entry) =>
      containsSensitiveOutput(entry, context, depth + 1),
    );
  if (typeof value !== "object" || value === null) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (
      SENSITIVE_PROPERTY_NAMES.has(key.replaceAll(/[-_\s]/g, "").toLowerCase())
    )
      return true;
    if (containsSensitiveOutput(key, context, depth + 1)) return true;
    if (containsSensitiveOutput(entry, context, depth + 1)) return true;
  }
  return false;
}

function hasCredentialUrl(value: string): boolean {
  const wholeValue = value.trim();
  if (/^https?:\/\//i.test(wholeValue)) {
    try {
      if (urlHasCredentials(new URL(wholeValue))) return true;
    } catch {
      // Fall through to embedded URL checks for ordinary text.
    }
  }

  for (const match of value.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const candidate = (match[0] ?? "").replace(/[),.;\]}]+$/, "");
    try {
      if (urlHasCredentials(new URL(candidate))) return true;
    } catch {
      // An unrelated malformed URL is ordinary user data, not a credential.
    }
  }
  return false;
}

function urlHasCredentials(url: URL): boolean {
  const credentialKeys = new Set([
    "key",
    "token",
    "api_key",
    "apikey",
    "access_token",
  ]);
  const hasCredentialParameter = (parameters: URLSearchParams) =>
    [...parameters.keys()].some((key) => credentialKeys.has(key.toLowerCase()));
  const fragment = url.hash.slice(1);
  const hasCredentialFragment =
    fragment.includes("=") &&
    [...new URLSearchParams(fragment)].some(
      ([key, value]) => credentialKeys.has(key.toLowerCase()) && value !== "",
    );
  return (
    url.username !== "" ||
    url.password !== "" ||
    hasCredentialParameter(url.searchParams) ||
    hasCredentialFragment
  );
}

function containsConfiguredUploadPath(value: string, root: string): boolean {
  const normalized = root.replace(/[\\/]+$/, "");
  if (normalized === "" || normalized === "/" || /^[a-z]:$/i.test(normalized))
    return false;

  let offset = 0;
  while (offset < value.length) {
    const index = value.indexOf(normalized, offset);
    if (index === -1) return false;
    const before = index === 0 ? "" : (value[index - 1] ?? "");
    const after = value[index + normalized.length] ?? "";
    const startsAtBoundary = before === "" || !/[A-Za-z0-9_.-]/.test(before);
    const endsAtBoundary = after === "" || after === "/" || after === "\\";
    if (startsAtBoundary && endsAtBoundary) return true;
    offset = index + normalized.length;
  }
  return false;
}

function containsDelimitedValue(value: string, needle: string): boolean {
  if (!needle) return false;
  let offset = 0;
  while (offset < value.length) {
    const index = value.indexOf(needle, offset);
    if (index === -1) return false;
    const before = index === 0 ? "" : (value[index - 1] ?? "");
    const after = value[index + needle.length] ?? "";
    const leftDelimited = before === "" || !/[A-Za-z0-9]/.test(before);
    const rightDelimited = after === "" || !/[A-Za-z0-9]/.test(after);
    if (leftDelimited && rightDelimited) return true;
    offset = index + needle.length;
  }
  return false;
}

export function registerTool(
  server: McpServer,
  tool: ToolDefinition,
  baseContext: ToolRegistrationContext,
): void {
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      annotations: tool.annotations,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
    },
    async (rawInput: unknown, requestContext: ServerContext) => {
      const requestId = crypto.randomUUID();
      const startedAt = performance.now();
      const logger = baseContext.logger.child({
        requestId,
        toolName: tool.name,
      });
      logger.debug("tool invocation started");
      try {
        // McpServer validates the complete Standard Schema before invoking
        // this callback. Re-parsing here would apply defaults and transforms
        // twice for schemas that normalize their input.
        const input = rawInput as z.infer<typeof tool.inputSchema>;
        const context: ToolContext = {
          trello: baseContext.trello,
          logger,
          requestId,
        };
        const result = await baseContext.trello.withLogger(
          logger,
          () => tool.handler(input, context),
          requestContext.mcpReq.signal,
        );
        const wireResult = asStructuredResult(result, tool.outputSchema, {
          ...(baseContext.sensitiveValues
            ? { sensitiveValues: baseContext.sensitiveValues }
            : {}),
          ...(baseContext.uploadRoot
            ? { uploadRoot: baseContext.uploadRoot }
            : {}),
        });
        if (wireResult.isError) {
          logger.warn(
            {
              durationMs: Math.round(performance.now() - startedAt),
              errorType: "OutputValidationError",
            },
            "tool output rejected",
          );
          return wireResult;
        }
        logger.debug(
          { durationMs: Math.round(performance.now() - startedAt) },
          "tool invocation completed",
        );
        return wireResult;
      } catch (error) {
        const appError = toAppError(error);
        logger.warn(
          {
            durationMs: Math.round(performance.now() - startedAt),
            errorType: appError.name,
            ...safeErrorLogDetails(appError.details),
          },
          "tool invocation failed",
        );
        throw toMcpError(appError);
      }
    },
  );
}

function safeErrorLogDetails(
  details: Record<string, string | number | boolean | undefined> | undefined,
): { resourceType?: string; statusCode?: number } {
  if (!details) return {};

  return {
    ...(typeof details.resourceType === "string"
      ? { resourceType: details.resourceType }
      : {}),
    ...(typeof details.status === "number"
      ? { statusCode: details.status }
      : {}),
  };
}

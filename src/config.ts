import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  isLoopbackHost,
  isValidAllowedHttpHostname,
  parseHttpOrigin,
} from "./http-host.js";
import { TransportConfigSchema } from "./transport-config.js";
import { allTools } from "./trello/tools.js";

export { TransportConfigSchema };

const configurationGuidance = {
  TRELLO_ATTACHMENT_UPLOAD_ROOT:
    "TRELLO_ATTACHMENT_UPLOAD_ROOT must be an absolute path.",
  MCP_ALLOWED_ORIGINS:
    "Use an exact browser origin with a scheme and host and no path, for example https://client.example.",
  MCP_ALLOWED_HOSTS:
    "Use exact hostnames only, separated by commas, without schemes, ports, paths, or wildcards.",
  MCP_AUTH_TOKEN:
    "A non-loopback HTTP bind requires MCP_AUTH_TOKEN. Set a bearer token, use HOST=127.0.0.1, or explicitly set ALLOW_UNAUTHENTICATED_EXPOSURE=true if access is secured elsewhere.",
};

const builtInToolNames = new Set(allTools.map(({ name }) => name));
const ToolNamesSchema = z.string().transform((value, ctx) => {
  const names = new Set<string>();
  for (const [index, entry] of value.split(",").entries()) {
    const name = entry.trim();
    if (builtInToolNames.has(name)) {
      names.add(name);
    } else {
      // Identify the entry by position so a pasted credential never reaches logs.
      ctx.addIssue({
        code: "custom",
        path: [index],
        params: { reason: name ? "unknown" : "blank" },
        message: name
          ? `Entry ${index + 1} is unknown. Use an exact, case-sensitive name from the built-in tool catalog.`
          : `Entry ${index + 1} is blank. Supply a tool name or unset the variable.`,
      });
    }
  }
  return names;
});

const LogLevelSchema = z.enum([
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
]);

const positiveIntegerEnv = (defaultValue: number) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? undefined : value,
    z.coerce.number().int().positive().default(defaultValue),
  );

const EnvironmentSchema = TransportConfigSchema.extend({
  TRELLO_API_KEY: z.string().min(1, "TRELLO_API_KEY is required"),
  TRELLO_TOKEN: z.string().min(1, "TRELLO_TOKEN is required"),
  TRELLO_ENABLED_TOOLS: ToolNamesSchema.optional(),
  TRELLO_DISABLED_TOOLS: ToolNamesSchema.optional(),
  MCP_AUTH_TOKEN: z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z.string().trim().min(1).optional(),
    )
    .describe(
      "Bearer token for HTTP MCP requests. Required for a non-loopback HTTP bind unless explicitly overridden.",
    ),
  TRELLO_ATTACHMENT_UPLOAD_ROOT: z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z
        .string()
        .trim()
        .min(1)
        .refine(isAbsolute, {
          message: configurationGuidance.TRELLO_ATTACHMENT_UPLOAD_ROOT,
        })
        .optional(),
    )
    .describe(
      "Optional server-side directory that enables local file attachment uploads.",
    ),
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((value) => value.split(",").map((entry) => entry.trim()))
    .pipe(
      z
        .array(
          z
            .string()
            .refine(
              (origin) =>
                origin === "" || parseHttpOrigin(origin) !== undefined,
              { message: configurationGuidance.MCP_ALLOWED_ORIGINS },
            ),
        )
        // Keep blank entries through validation to preserve diagnostic positions.
        .transform((origins) => origins.filter(Boolean)),
    ),
  MCP_ALLOWED_HOSTS: z
    .string()
    .default("")
    .transform((value) =>
      value === "" ? [] : value.split(",").map((entry) => entry.trim()),
    )
    .pipe(
      z.array(
        z.string().refine(isValidAllowedHttpHostname, {
          message: configurationGuidance.MCP_ALLOWED_HOSTS,
        }),
      ),
    )
    .transform((hosts) => [...new Set(hosts.map((host) => host.toLowerCase()))])
    .describe(
      "Optional exact HTTP Host names for direct DNS/LAN clients or a reverse proxy that rewrites Host.",
    ),
  ALLOW_UNAUTHENTICATED_EXPOSURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  LOG_LEVEL: LogLevelSchema.default("info"),
  TRELLO_RATE_LIMIT_CAPACITY: positiveIntegerEnv(100),
  TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: positiveIntegerEnv(10_000),
  TRELLO_RETRY_MAX_ATTEMPTS: positiveIntegerEnv(3),
  TRELLO_RETRY_BASE_DELAY_MS: positiveIntegerEnv(100),
  TRELLO_RETRY_MAX_DELAY_MS: positiveIntegerEnv(2_000),
});

const ConfigSchema = EnvironmentSchema.refine(
  (config) =>
    config.TRANSPORT === "stdio" ||
    isLoopbackHost(config.HOST) ||
    Boolean(config.MCP_AUTH_TOKEN) ||
    config.ALLOW_UNAUTHENTICATED_EXPOSURE,
  {
    path: ["MCP_AUTH_TOKEN"],
    message: configurationGuidance.MCP_AUTH_TOKEN,
  },
).transform(({ TRELLO_ENABLED_TOOLS, TRELLO_DISABLED_TOOLS, ...config }) => ({
  ...config,
  tools: allTools.filter(
    ({ name }) =>
      (!TRELLO_ENABLED_TOOLS || TRELLO_ENABLED_TOOLS.has(name)) &&
      !TRELLO_DISABLED_TOOLS?.has(name),
  ),
}));

export type Config = z.infer<typeof ConfigSchema>;

type ConfigurationSetting = keyof typeof EnvironmentSchema.shape;
type ConfigurationIssueReason = "blank" | "unknown" | "missing" | "invalid";

export type ConfigurationIssue = {
  setting: ConfigurationSetting;
  reason: ConfigurationIssueReason;
  position?: number;
  message?: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse(env);
}

export function configurationIssues(
  error: z.ZodError,
  env: NodeJS.ProcessEnv,
): ConfigurationIssue[] | undefined {
  const guidance: Partial<Record<ConfigurationSetting, string>> =
    configurationGuidance;
  const issues: ConfigurationIssue[] = [];
  for (const issue of error.issues) {
    const [key, index] = issue.path;
    if (typeof key !== "string" || !Object.hasOwn(EnvironmentSchema.shape, key))
      return undefined;

    const setting = key as ConfigurationSetting;
    const diagnostic: ConfigurationIssue = { setting, reason: "invalid" };
    if (issue.code === "custom") {
      const reason: unknown = issue.params?.reason;
      if (reason === "blank" || reason === "unknown")
        diagnostic.reason = reason;
      const message = guidance[setting];
      if (message) diagnostic.message = message;
    } else if (
      issue.code === "invalid_type" &&
      (setting === "TRELLO_API_KEY" || setting === "TRELLO_TOKEN") &&
      env[setting] === undefined
    ) {
      diagnostic.reason = "missing";
    }
    if (typeof index === "number") diagnostic.position = index + 1;
    issues.push(diagnostic);
  }
  return issues;
}

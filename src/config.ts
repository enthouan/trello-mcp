import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  DEFAULT_HTTP_HOST,
  isLoopbackHost,
  normalizeHttpHost,
  parseHttpOrigin,
} from "./http-host.js";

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

export const TransportConfigSchema = z.object({
  TRANSPORT: z.enum(["http", "stdio"]).default("http"),
  HOST: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_HTTP_HOST)
    .transform(normalizeHttpHost),
  PORT: z.coerce.number().int().positive().max(65_535).default(3000),
});

const EnvironmentSchema = TransportConfigSchema.extend({
  TRELLO_API_KEY: z.string().min(1, "TRELLO_API_KEY is required"),
  TRELLO_TOKEN: z.string().min(1, "TRELLO_TOKEN is required"),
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
          message: "TRELLO_ATTACHMENT_UPLOAD_ROOT must be an absolute path.",
        })
        .optional(),
    )
    .describe(
      "Optional server-side directory that enables local file attachment uploads.",
    ),
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(
        z.string().refine((origin) => parseHttpOrigin(origin) !== undefined, {
          message:
            "Use an exact browser origin with a scheme and host and no path, for example https://client.example.",
        }),
      ),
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
    message:
      "A non-loopback HTTP bind requires MCP_AUTH_TOKEN. Set a bearer token, use HOST=127.0.0.1, or explicitly set ALLOW_UNAUTHENTICATED_EXPOSURE=true if access is secured elsewhere.",
  },
);

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse(env);
}

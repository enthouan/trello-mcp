import { z } from "zod";
import { DEFAULT_HTTP_HOST, normalizeHttpHost } from "./http-host.js";

// The container health probe only needs these settings.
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

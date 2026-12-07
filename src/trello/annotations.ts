import type { ExplicitToolAnnotations } from "../utils/tool.js";

// Every tool talks to Trello, including diagnostics and local file uploads.
// For reads, spell out the mutation hints as non-destructive and idempotent.
export const trelloAnnotations = {
  readOnly: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  additive: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  idempotentDestructive: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  nonIdempotentDestructive: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
} as const satisfies Record<string, ExplicitToolAnnotations>;

import { z } from "zod";
import type { ToolDefinition } from "../src/utils/tool.js";

type Schema = z.core.JSONSchema.JSONSchema;

// Keep the subset exposed by the registered inputs readable. In particular,
// quote literal alternatives so "top" or "bottom" doesn't exclude a number.
function describeType(field: Schema): string {
  if (field.anyOf) return field.anyOf.map(describeType).join(" or ");
  if (field.const !== undefined) return JSON.stringify(field.const);

  switch (field.type) {
    case "array": {
      const { items, minItems } = field;
      if (!items || typeof items !== "object" || Array.isArray(items)) {
        throw new Error("Catalog arrays need an item type.");
      }
      const minimum = minItems ? ` (minimum ${minItems})` : "";
      return `array${minimum} · each item is a ${describeType(items)}`;
    }
    case "string": {
      if (field.enum) return `string (one of ${field.enum.join(", ")})`;
      if (field.format) return `string (${field.format})`;
      if (field.maxLength !== undefined) {
        return `string (${field.minLength ?? 0}–${field.maxLength} characters)`;
      }
      if (field.minLength === 1) return "non-empty string";
      return field.minLength
        ? `string (at least ${field.minLength} characters)`
        : "string";
    }
    case "integer":
    case "number": {
      const min =
        field.minimum === Number.MIN_SAFE_INTEGER ? undefined : field.minimum;
      const max =
        field.maximum === Number.MAX_SAFE_INTEGER ? undefined : field.maximum;
      if (min !== undefined && max !== undefined)
        return `${field.type} (${min}–${max})`;
      if (min !== undefined) return `${field.type} (minimum ${min})`;
      if (max !== undefined) return `${field.type} (maximum ${max})`;
      return field.type;
    }
    case "boolean":
    case "null":
      return field.type;
    default:
      throw new Error("Unhandled tool input type in the catalog.");
  }
}

export function describeToolInputs(tool: ToolDefinition) {
  // Use the same input projection as MCP discovery. Output schemas mark
  // defaulted fields as required even though callers may omit them.
  const schema = z.toJSONSchema(tool.inputSchema, {
    io: "input",
    target: "draft-2020-12",
  });
  if (schema.type !== "object" || !schema.properties) {
    throw new Error(`Tool input schema is not an object: ${tool.name}`);
  }

  return Object.entries(schema.properties).map(([name, field]) => {
    if (typeof field === "boolean" || !field.description?.trim()) {
      throw new Error(`Missing input description: ${tool.name}.${name}`);
    }

    return {
      name,
      description: field.description.trim(),
      required: schema.required?.includes(name) ?? false,
      type: describeType(field),
      defaultValue: JSON.stringify(field.default),
    };
  });
}

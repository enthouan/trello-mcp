import type { ExplicitToolAnnotations } from "../src/utils/tool.js";

export const toolBehaviorLabels = {
  read: "Read-only",
  additive: "Additive",
  destructive: "May overwrite or remove",
} as const;

export const toolRepeatLabels = {
  idempotent: "No added effect on repeat",
  mayChange: "May change on repeat",
} as const;

export function describeToolBehavior(annotations: ExplicitToolAnnotations) {
  if (annotations.readOnlyHint) {
    return {
      kind: "read",
      label: toolBehaviorLabels.read,
      repeat: undefined,
    } as const;
  }

  const kind = annotations.destructiveHint ? "destructive" : "additive";
  return {
    kind,
    label: toolBehaviorLabels[kind],
    repeat: annotations.idempotentHint
      ? toolRepeatLabels.idempotent
      : toolRepeatLabels.mayChange,
  };
}

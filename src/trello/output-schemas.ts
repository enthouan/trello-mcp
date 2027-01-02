import { z } from "zod";
import {
  TrelloActionListSchema,
  TrelloActionSchema,
  TrelloAttachmentListSchema,
  TrelloAttachmentSchema,
  TrelloBoardLabelNamesSchema,
  TrelloBoardListSchema,
  TrelloBoardMembershipListSchema,
  TrelloBoardPreferencesSchema,
  TrelloBoardSchema,
  TrelloCardLabelsSchema,
  TrelloCardListSchema,
  TrelloCardSchema,
  TrelloChecklistItemListSchema,
  TrelloChecklistItemSchema,
  TrelloChecklistListSchema,
  TrelloChecklistSchema,
  TrelloCustomFieldItemSchema,
  TrelloCustomFieldOptionOutputSchema,
  TrelloCustomFieldSchema,
  TrelloIdSchema,
  TrelloLabelListSchema,
  TrelloLabelSchema,
  TrelloListListSchema,
  TrelloListSchema,
  TrelloMemberListSchema,
  TrelloMemberSchema,
  TrelloOrganizationListSchema,
  TrelloOrganizationSchema,
  TrelloSearchMemberListSchema,
  TrelloSearchResultsOutputSchema,
  TrelloTokenSchema,
} from "./types.js";

export const TrelloDeleteResultOutputSchema = z
  .object({ _value: z.union([z.string(), z.null()]).optional() })
  .strict();

const TrelloBoardFieldObjectOutputSchema = z
  .object({
    ...TrelloBoardPreferencesSchema.shape,
    ...TrelloBoardLabelNamesSchema.shape,
    _value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    error: z.never().optional(),
    message: z.never().optional(),
  })
  .passthrough();

export const TrelloBoardFieldOutputSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  TrelloBoardFieldObjectOutputSchema,
]);

export const CardMemberAddedOutputSchema = z
  .object({
    success: z.literal(true),
    action: z.literal("member_added"),
    cardId: TrelloIdSchema,
    memberId: TrelloIdSchema,
  })
  .strict();
export const CardMemberRemovedOutputSchema = z
  .object({
    success: z.literal(true),
    action: z.literal("member_removed"),
    cardId: TrelloIdSchema,
    memberId: TrelloIdSchema,
  })
  .strict();
export const CardLabelAddedOutputSchema = z
  .object({
    success: z.literal(true),
    action: z.literal("label_added"),
    cardId: TrelloIdSchema,
    labelId: TrelloIdSchema,
  })
  .strict();
export const CardLabelRemovedOutputSchema = z
  .object({
    success: z.literal(true),
    action: z.literal("label_removed"),
    cardId: TrelloIdSchema,
    labelId: TrelloIdSchema,
  })
  .strict();

export const TrelloCardCustomFieldResultOutputSchema = z
  .union([TrelloCustomFieldItemSchema, TrelloDeleteResultOutputSchema])
  .meta({ type: "object" });

export const toolOutputSchemas = {
  auth_whoami: TrelloMemberSchema,
  auth_token_info: TrelloTokenSchema,
  list_boards: TrelloBoardListSchema,
  board_create: TrelloBoardSchema,
  board_get: TrelloBoardSchema,
  board_field_get: TrelloBoardFieldOutputSchema,
  board_actions: TrelloActionListSchema,
  board_lists: TrelloListListSchema,
  board_cards: TrelloCardListSchema,
  board_custom_fields: z.array(TrelloCustomFieldSchema),
  board_labels: TrelloLabelListSchema,
  board_members: TrelloMemberListSchema,
  board_memberships: TrelloBoardMembershipListSchema,
  list_workspaces: TrelloOrganizationListSchema,
  workspace_get: TrelloOrganizationSchema,
  workspace_boards: TrelloBoardListSchema,
  workspace_members: TrelloMemberListSchema,
  workspace_actions: TrelloActionListSchema,
  member_get: TrelloMemberSchema,
  member_boards: TrelloBoardListSchema,
  member_cards: TrelloCardListSchema,
  member_workspaces: TrelloOrganizationListSchema,
  list_get: TrelloListSchema,
  list_create: TrelloListSchema,
  list_update: TrelloListSchema,
  list_archive: TrelloListSchema,
  list_move_to_board: TrelloListSchema,
  list_actions: TrelloActionListSchema,
  label_get: TrelloLabelSchema,
  label_create: TrelloLabelSchema,
  label_update: TrelloLabelSchema,
  label_delete: TrelloDeleteResultOutputSchema,
  card_label_add: CardLabelAddedOutputSchema,
  card_label_remove: CardLabelRemovedOutputSchema,
  custom_field_get: TrelloCustomFieldSchema,
  custom_field_options: z.array(TrelloCustomFieldOptionOutputSchema),
  search: TrelloSearchResultsOutputSchema,
  search_members: TrelloSearchMemberListSchema,
  card_get: TrelloCardSchema,
  card_board: TrelloBoardSchema,
  card_list: TrelloListSchema,
  card_labels: TrelloCardLabelsSchema,
  list_cards: TrelloCardListSchema,
  card_create: TrelloCardSchema,
  card_update: TrelloCardSchema,
  card_due_date_set: TrelloCardSchema,
  card_position_set: TrelloCardSchema,
  card_cover_set: TrelloCardSchema,
  card_label_create_and_add: TrelloLabelSchema,
  card_delete: TrelloDeleteResultOutputSchema,
  card_move: TrelloCardSchema,
  card_archive: TrelloCardSchema,
  card_attachments: TrelloAttachmentListSchema,
  card_attachment_get: TrelloAttachmentSchema,
  card_attachment_add_url: TrelloAttachmentSchema,
  card_attachment_upload: TrelloAttachmentSchema,
  card_attachment_delete: TrelloDeleteResultOutputSchema,
  card_checklists: TrelloChecklistListSchema,
  card_checklist_create: TrelloChecklistSchema,
  card_checklist_update: TrelloChecklistSchema,
  card_checklist_delete: TrelloDeleteResultOutputSchema,
  card_checklist_item_create: TrelloChecklistItemSchema,
  card_checklist_items: TrelloChecklistItemListSchema,
  card_checklist_item_update: TrelloChecklistItemSchema,
  card_checklist_item_set_checked: TrelloChecklistItemSchema,
  card_checklist_item_move: TrelloChecklistItemSchema,
  card_checklist_item_delete: TrelloDeleteResultOutputSchema,
  card_custom_field_items: z.array(TrelloCustomFieldItemSchema),
  card_custom_field_set: TrelloCardCustomFieldResultOutputSchema,
  card_custom_field_clear: TrelloCardCustomFieldResultOutputSchema,
  card_members: TrelloMemberListSchema,
  card_member_add: CardMemberAddedOutputSchema,
  card_member_remove: CardMemberRemovedOutputSchema,
  card_comment_add: TrelloActionSchema,
  card_comment_update: TrelloActionSchema,
  card_comment_delete: TrelloDeleteResultOutputSchema,
  card_actions: TrelloActionListSchema,
} satisfies Record<string, z.ZodType>;

export type ToolOutputName = keyof typeof toolOutputSchemas;

export function outputSchemaForTool(name: string): z.ZodType {
  if (!Object.hasOwn(toolOutputSchemas, name))
    throw new Error(`Missing output schema for tool ${name}.`);
  const schema = toolOutputSchemas[name as ToolOutputName];
  return schema;
}

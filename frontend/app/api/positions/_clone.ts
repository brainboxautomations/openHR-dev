import type { Tables, TablesInsert } from "@/types/database.types";

export const CLONE_SOURCE_SELECT =
  "id, title, department, locations, remote_flag, position_type, education_level, education_level_required, experience_level, salary_from, salary_to, salary_period, salary_currency, description, publish_mode, application_form_config, application_questionnaire_id, assigned_pipeline_id, email_sender_name, hiring_team";

export const CLONE_STAGE_SELECT = "id, name, sort_order, source_template_stage_id";

export const CLONE_ACTION_SELECT =
  "position_stage_id, type, enabled, delay_minutes, sort_order, message_template_id, questionnaire_template_id, reminder_config, target_position_stage_id";

type CloneSource = Omit<Tables<"positions">, "slug" | "status" | "created_at" | "updated_at">;

type SourceStage = Pick<
  Tables<"position_stages">,
  "id" | "name" | "sort_order" | "source_template_stage_id"
>;

type SourceAction = Pick<
  Tables<"stage_actions">,
  | "position_stage_id"
  | "type"
  | "enabled"
  | "delay_minutes"
  | "sort_order"
  | "message_template_id"
  | "questionnaire_template_id"
  | "reminder_config"
  | "target_position_stage_id"
>;

export function clonedTitle(title: string): string {
  return `${title} (copy)`;
}

export function clonedPositionRow(source: CloneSource, slug: string): TablesInsert<"positions"> {
  return {
    title: clonedTitle(source.title),
    slug,
    status: "draft",
    department: source.department,
    locations: source.locations,
    remote_flag: source.remote_flag,
    position_type: source.position_type,
    education_level: source.education_level,
    education_level_required: source.education_level_required,
    experience_level: source.experience_level,
    salary_from: source.salary_from,
    salary_to: source.salary_to,
    salary_period: source.salary_period,
    salary_currency: source.salary_currency,
    description: source.description,
    publish_mode: source.publish_mode,
    application_form_config: source.application_form_config,
    application_questionnaire_id: source.application_questionnaire_id,
    assigned_pipeline_id: source.assigned_pipeline_id,
    email_sender_name: source.email_sender_name,
    hiring_team: source.hiring_team,
  };
}

export type StageCopyPlan = {
  rows: TablesInsert<"position_stages">[];
  stageIdMap: Map<string, string>;
};

export function planStageCopies(
  stages: SourceStage[],
  positionId: string,
  newId: () => string = () => crypto.randomUUID(),
): StageCopyPlan {
  const stageIdMap = new Map<string, string>();
  const rows = stages.map((stage) => {
    const id = newId();
    stageIdMap.set(stage.id, id);
    return {
      id,
      position_id: positionId,
      name: stage.name,
      sort_order: stage.sort_order,
      source_template_stage_id: stage.source_template_stage_id,
    };
  });
  return { rows, stageIdMap };
}

export function planActionCopies(
  actions: SourceAction[],
  stageIdMap: Map<string, string>,
): TablesInsert<"stage_actions">[] {
  return actions.flatMap((action) => {
    const positionStageId = stageIdMap.get(action.position_stage_id);
    if (!positionStageId) return [];
    const targetPositionStageId = action.target_position_stage_id
      ? (stageIdMap.get(action.target_position_stage_id) ?? null)
      : null;
    return [
      {
        position_stage_id: positionStageId,
        type: action.type,
        enabled: action.enabled,
        delay_minutes: action.delay_minutes,
        sort_order: action.sort_order,
        message_template_id: action.message_template_id,
        questionnaire_template_id: action.questionnaire_template_id,
        reminder_config: action.reminder_config,
        target_position_stage_id: targetPositionStageId,
      },
    ];
  });
}

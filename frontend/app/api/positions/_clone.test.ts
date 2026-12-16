import { describe, expect, it } from "vitest";

import {
  clonedPositionRow,
  clonedTitle,
  planActionCopies,
  planStageCopies,
} from "@/app/api/positions/_clone";

const SOURCE = {
  id: "source-position",
  title: "Growth Engineer",
  department: "Engineering",
  locations: [{ country: "United Kingdom", detail: "London" }],
  remote_flag: true,
  position_type: "Full-time",
  education_level: "Bachelor's degree",
  education_level_required: true,
  experience_level: "Senior (5+ years)",
  salary_from: 90000,
  salary_to: 120000,
  salary_period: "year" as const,
  salary_currency: "GBP",
  description: "Build the growth funnel.",
  publish_mode: "unlisted" as const,
  application_form_config: { phone: "required" },
  application_questionnaire_id: "questionnaire-1",
  assigned_pipeline_id: "pipeline-1",
  email_sender_name: "Acme Talent",
  hiring_team: ["Priya"],
};

const STAGES = [
  { id: "old-applied", name: "Applied", sort_order: 1, source_template_stage_id: "template-1" },
  { id: "old-interview", name: "Interview", sort_order: 2, source_template_stage_id: "template-2" },
  { id: "old-hired", name: "Hired", sort_order: 3, source_template_stage_id: null },
];

function sequentialIds() {
  let n = 0;
  return () => `new-stage-${++n}`;
}

function action(overrides: Partial<Parameters<typeof planActionCopies>[0][number]> = {}) {
  return {
    position_stage_id: "old-applied",
    type: "send_email" as const,
    enabled: true,
    delay_minutes: 60,
    sort_order: 0,
    message_template_id: "template-email",
    questionnaire_template_id: null,
    reminder_config: null,
    target_position_stage_id: null,
    ...overrides,
  };
}

describe("clonedTitle", () => {
  it("marks the copy so it cannot be mistaken for the original", () => {
    expect(clonedTitle("Growth Engineer")).toBe("Growth Engineer (copy)");
  });
});

describe("clonedPositionRow", () => {
  it("starts the copy as a draft under its own slug", () => {
    const row = clonedPositionRow(SOURCE, "growth-engineer-copy");

    expect(row.status).toBe("draft");
    expect(row.slug).toBe("growth-engineer-copy");
    expect(row.title).toBe("Growth Engineer (copy)");
  });

  it("keeps every field the source was configured with", () => {
    const row = clonedPositionRow(SOURCE, "growth-engineer-copy");

    expect(row).toMatchObject({
      department: "Engineering",
      locations: SOURCE.locations,
      remote_flag: true,
      salary_from: 90000,
      salary_to: 120000,
      publish_mode: "unlisted",
      application_form_config: { phone: "required" },
      application_questionnaire_id: "questionnaire-1",
      assigned_pipeline_id: "pipeline-1",
      email_sender_name: "Acme Talent",
      hiring_team: ["Priya"],
    });
  });

  it("never carries the source's identity across", () => {
    const row = clonedPositionRow(SOURCE, "growth-engineer-copy");

    expect(row).not.toHaveProperty("id");
    expect(row).not.toHaveProperty("created_at");
  });
});

describe("planStageCopies", () => {
  it("copies every stage onto the new position in the same order", () => {
    const { rows } = planStageCopies(STAGES, "clone-position", sequentialIds());

    expect(rows).toEqual([
      {
        id: "new-stage-1",
        position_id: "clone-position",
        name: "Applied",
        sort_order: 1,
        source_template_stage_id: "template-1",
      },
      {
        id: "new-stage-2",
        position_id: "clone-position",
        name: "Interview",
        sort_order: 2,
        source_template_stage_id: "template-2",
      },
      {
        id: "new-stage-3",
        position_id: "clone-position",
        name: "Hired",
        sort_order: 3,
        source_template_stage_id: null,
      },
    ]);
  });

  it("maps each source stage to its copy", () => {
    const { stageIdMap } = planStageCopies(STAGES, "clone-position", sequentialIds());

    expect(stageIdMap.get("old-applied")).toBe("new-stage-1");
    expect(stageIdMap.get("old-hired")).toBe("new-stage-3");
  });
});

describe("planActionCopies", () => {
  const { stageIdMap } = planStageCopies(STAGES, "clone-position", sequentialIds());

  it("attaches each action to the copied stage", () => {
    const [copy] = planActionCopies([action({ position_stage_id: "old-interview" })], stageIdMap);

    expect(copy?.position_stage_id).toBe("new-stage-2");
    expect(copy?.message_template_id).toBe("template-email");
    expect(copy?.delay_minutes).toBe(60);
  });

  it("points a move-to-stage action at the matching stage on the new position", () => {
    const [copy] = planActionCopies(
      [
        action({
          type: "move_to_stage",
          message_template_id: null,
          target_position_stage_id: "old-hired",
        }),
      ],
      stageIdMap,
    );

    expect(copy?.target_position_stage_id).toBe("new-stage-3");
  });

  it("keeps a dangling move-to-stage action dangling rather than pointing it anywhere", () => {
    const [copy] = planActionCopies(
      [action({ type: "move_to_stage", message_template_id: null })],
      stageIdMap,
    );

    expect(copy?.target_position_stage_id).toBeNull();
  });

  it("never points a copy at a stage outside the new position", () => {
    const [copy] = planActionCopies(
      [
        action({
          type: "move_to_stage",
          message_template_id: null,
          target_position_stage_id: "stage-on-another-position",
        }),
      ],
      stageIdMap,
    );

    expect(copy?.target_position_stage_id).toBeNull();
  });

  it("drops an action whose stage was not copied", () => {
    expect(planActionCopies([action({ position_stage_id: "unknown" })], stageIdMap)).toEqual([]);
  });

  it("keeps a questionnaire action's reminder schedule", () => {
    const reminderConfig = { intervalDays: 2, maxReminders: 3 };
    const [copy] = planActionCopies(
      [
        action({
          type: "send_questionnaire",
          message_template_id: null,
          questionnaire_template_id: "questionnaire-1",
          reminder_config: reminderConfig,
        }),
      ],
      stageIdMap,
    );

    expect(copy?.questionnaire_template_id).toBe("questionnaire-1");
    expect(copy?.reminder_config).toEqual(reminderConfig);
  });
});

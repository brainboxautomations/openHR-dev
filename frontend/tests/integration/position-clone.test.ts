import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => {
  const { cookieJar } = await import("./_cookie-jar");
  return { cookies: async () => cookieJar };
});

import type { SupabaseClient } from "@supabase/supabase-js";

import { POST as clonePosition } from "@/app/api/positions/[id]/clone/route";
import type { Position } from "@/types/api";
import type { Database } from "@/types/database.types";
import {
  currentCookies,
  jsonRequest,
  restoreSession,
  routeParams,
  signInTestUser,
  signOutForRequest,
  type L3Session,
} from "./_harness";
import { seedPipelineForPosition, type PipelineFixture } from "./_stage-automation-fixture";

const ENDPOINT = "http://localhost:3000/api/positions";

type SourcePosition = {
  positionId: string;
  pipelineId: string;
  personId: string;
  stages: PipelineFixture;
  cleanup: () => Promise<void>;
};

let session: L3Session;
let sessionCookies: { name: string; value: string }[];
let source: SourcePosition;
const clonedIds: string[] = [];

async function seedSource(supabase: SupabaseClient<Database>): Promise<SourcePosition> {
  const suffix = crypto.randomUUID();

  const { data: pipeline, error: pipelineError } = await supabase
    .from("pipelines")
    .insert({ name: `L3 clone pipeline ${suffix}`, is_template: true })
    .select("id")
    .single();
  if (pipelineError || !pipeline) throw new Error(`seed pipeline: ${pipelineError?.message}`);

  const { data: position, error: positionError } = await supabase
    .from("positions")
    .insert({
      title: `L3 Clone Source ${suffix}`,
      slug: `l3-clone-${suffix}`,
      department: "Engineering",
      locations: [{ country: "United Kingdom", detail: "London" }],
      remote_flag: true,
      salary_from: 85000,
      salary_to: 110000,
      salary_period: "year",
      salary_currency: "GBP",
      assigned_pipeline_id: pipeline.id,
      email_sender_name: "Acme Talent",
      status: "open",
    })
    .select("id")
    .single();
  if (positionError || !position) throw new Error(`seed position: ${positionError?.message}`);

  const stages = await seedPipelineForPosition(supabase, position.id);

  const { error: actionError } = await supabase.from("stage_actions").insert([
    {
      position_stage_id: stages.stageOneId,
      type: "send_email",
      delay_minutes: 30,
      message_template_id: stages.templateId,
    },
    {
      position_stage_id: stages.stageTwoId,
      type: "move_to_stage",
      delay_minutes: 60,
      target_position_stage_id: stages.stageThreeId,
    },
  ]);
  if (actionError) throw new Error(`seed actions: ${actionError.message}`);

  const { data: person, error: personError } = await supabase
    .from("people")
    .insert({ first_name: "Clone", last_name: "Source", email: `l3-clone-${suffix}@example.com` })
    .select("id")
    .single();
  if (personError || !person) throw new Error(`seed person: ${personError?.message}`);

  const { error: applicationError } = await supabase
    .from("applications")
    .insert({ person_id: person.id, position_id: position.id });
  if (applicationError) throw new Error(`seed application: ${applicationError.message}`);

  return {
    positionId: position.id,
    pipelineId: pipeline.id,
    personId: person.id,
    stages,
    cleanup: async () => {
      await supabase.from("positions").delete().eq("id", position.id);
      await supabase.from("people").delete().eq("id", person.id);
      await stages.cleanup();
      await supabase.from("pipelines").delete().eq("id", pipeline.id);
    },
  };
}

async function runClone(positionId: string) {
  const response = await clonePosition(
    jsonRequest(`${ENDPOINT}/${positionId}/clone`, "POST", {}),
    routeParams({ id: positionId }),
  );
  const body = (await response.json()) as { position?: Position; error?: string };
  if (body.position) clonedIds.push(body.position.id);
  return { status: response.status, body };
}

async function stagesOf(positionId: string) {
  const { data } = await session.supabase
    .from("position_stages")
    .select("id, name, sort_order")
    .eq("position_id", positionId)
    .order("sort_order");
  return data ?? [];
}

async function actionsOn(stageIds: string[]) {
  const { data } = await session.supabase
    .from("stage_actions")
    .select(
      "id, position_stage_id, type, delay_minutes, message_template_id, target_position_stage_id",
    )
    .in("position_stage_id", stageIds);
  return data ?? [];
}

beforeAll(async () => {
  session = await signInTestUser();
  sessionCookies = currentCookies();
  source = await seedSource(session.supabase);
});

afterEach(() => {
  restoreSession(sessionCookies);
});

afterAll(async () => {
  restoreSession(sessionCookies);
  if (clonedIds.length > 0) await session.supabase.from("positions").delete().in("id", clonedIds);
  await source.cleanup();
});

describe("cloning a position is auth-gated", () => {
  it("401s without a session", async () => {
    signOutForRequest();
    const { status } = await runClone(source.positionId);
    expect(status).toBe(401);
  });

  it("404s a position that does not exist", async () => {
    const { status } = await runClone(crypto.randomUUID());
    expect(status).toBe(404);
  });
});

describe("cloning a position", () => {
  it("creates a draft copy with its own slug and the source's fields", async () => {
    const { status, body } = await runClone(source.positionId);

    expect(status).toBe(201);
    const copy = body.position!;
    expect(copy.id).not.toBe(source.positionId);
    expect(copy.status).toBe("draft");
    expect(copy.title).toMatch(/^L3 Clone Source .+ \(copy\)$/);
    expect(copy.slug).toMatch(/-copy(-\d+)?$/);
    expect(copy.department).toBe("Engineering");
    expect(copy.salaryFrom).toBe(85000);
    expect(copy.assignedPipelineId).toBe(source.pipelineId);
    expect(copy.emailSenderName).toBe("Acme Talent");
    expect(copy.candidateCount).toBe(0);
  });

  it("copies the source's own stages in order", async () => {
    const { body } = await runClone(source.positionId);
    const copyStages = await stagesOf(body.position!.id);

    expect(copyStages.map((stage) => [stage.name, stage.sort_order])).toEqual([
      ["Applied", 1],
      ["Interview", 2],
      ["Hired", 3],
    ]);
    const sourceStageIds = (await stagesOf(source.positionId)).map((stage) => stage.id);
    for (const stage of copyStages) expect(sourceStageIds).not.toContain(stage.id);
  });

  it("copies every stage action and points move-to-stage at the copy's own stage", async () => {
    const { body } = await runClone(source.positionId);
    const copyStages = await stagesOf(body.position!.id);
    const copyStageIds = copyStages.map((stage) => stage.id);
    const byName = new Map(copyStages.map((stage) => [stage.name, stage.id]));

    const actions = await actionsOn(copyStageIds);
    expect(actions).toHaveLength(2);

    const email = actions.find((action) => action.type === "send_email");
    expect(email?.position_stage_id).toBe(byName.get("Applied"));
    expect(email?.message_template_id).toBe(source.stages.templateId);
    expect(email?.delay_minutes).toBe(30);

    const move = actions.find((action) => action.type === "move_to_stage");
    expect(move?.position_stage_id).toBe(byName.get("Interview"));
    expect(move?.target_position_stage_id).toBe(byName.get("Hired"));
    expect(move?.target_position_stage_id).not.toBe(source.stages.stageThreeId);
  });

  it("leaves the source's actions pointing at the source's stages", async () => {
    await runClone(source.positionId);

    const actions = await actionsOn([source.stages.stageTwoId]);
    expect(actions[0]?.target_position_stage_id).toBe(source.stages.stageThreeId);
  });

  it("copies no candidates", async () => {
    const { body } = await runClone(source.positionId);

    const { count } = await session.supabase
      .from("applications")
      .select("id", { count: "exact", head: true })
      .eq("position_id", body.position!.id);
    expect(count).toBe(0);

    const { count: sourceCount } = await session.supabase
      .from("applications")
      .select("id", { count: "exact", head: true })
      .eq("position_id", source.positionId);
    expect(sourceCount).toBe(1);
  });

  it("gives every copy a different slug", async () => {
    const first = await runClone(source.positionId);
    const second = await runClone(source.positionId);

    expect(first.body.position!.slug).not.toBe(second.body.position!.slug);
  });
});

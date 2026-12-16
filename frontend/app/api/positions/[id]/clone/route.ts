import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { apiError, apiUnexpected, requireUser } from "@/app/api/_helpers";
import { mapPosition } from "@/app/api/_mappers";
import {
  CLONE_ACTION_SELECT,
  CLONE_SOURCE_SELECT,
  CLONE_STAGE_SELECT,
  clonedPositionRow,
  clonedTitle,
  planActionCopies,
  planStageCopies,
} from "@/app/api/positions/_clone";
import { POSITION_DETAIL_SELECT, uniqueSlug } from "@/app/api/positions/_shared";
import type { Database } from "@/types/database.types";

type RouteContext = { params: Promise<{ id: string }> };

async function copyStagesAndActions(
  supabase: SupabaseClient<Database>,
  sourceId: string,
  cloneId: string,
): Promise<string | null> {
  const { data: stages, error: stagesErr } = await supabase
    .from("position_stages")
    .select(CLONE_STAGE_SELECT)
    .eq("position_id", sourceId)
    .order("sort_order");
  if (stagesErr) return stagesErr.message;
  if (!stages || stages.length === 0) return null;

  const { rows, stageIdMap } = planStageCopies(stages, cloneId);
  const { error: insertStagesErr } = await supabase.from("position_stages").insert(rows);
  if (insertStagesErr) return `Copying the stages failed: ${insertStagesErr.message}`;

  const { data: actions, error: actionsErr } = await supabase
    .from("stage_actions")
    .select(CLONE_ACTION_SELECT)
    .in(
      "position_stage_id",
      stages.map((stage) => stage.id),
    );
  if (actionsErr) return actionsErr.message;

  const actionRows = planActionCopies(actions ?? [], stageIdMap);
  if (actionRows.length === 0) return null;

  const { error: insertActionsErr } = await supabase.from("stage_actions").insert(actionRows);
  if (insertActionsErr) return `Copying the stage actions failed: ${insertActionsErr.message}`;

  return null;
}

async function discardClone(supabase: SupabaseClient<Database>, cloneId: string): Promise<void> {
  const { error } = await supabase.from("positions").delete().eq("id", cloneId);
  if (error)
    console.error("position-clone: could not discard a half-made copy", cloneId, error.message);
}

export async function POST(_request: NextRequest, { params }: RouteContext) {
  const ctx = await requireUser();
  if (ctx instanceof NextResponse) return ctx;
  const { supabase } = ctx;
  const { id } = await params;

  try {
    const { data: source, error: sourceErr } = await supabase
      .from("positions")
      .select(CLONE_SOURCE_SELECT)
      .eq("id", id)
      .maybeSingle();
    if (sourceErr) return apiError(sourceErr.message, 500);
    if (!source) return apiError("Position not found", 404);

    const slug = await uniqueSlug(supabase, clonedTitle(source.title));
    const { data: created, error: insertErr } = await supabase
      .from("positions")
      .insert(clonedPositionRow(source, slug))
      .select("id")
      .single();
    if (insertErr || !created) return apiError(insertErr?.message ?? "Insert failed", 500);

    const copyError = await copyStagesAndActions(supabase, id, created.id).catch(
      (error: unknown) => (error instanceof Error ? error.message : "Copying the pipeline failed"),
    );
    if (copyError) {
      await discardClone(supabase, created.id);
      return apiError(copyError, 500);
    }

    const { data: full, error: readErr } = await supabase
      .from("positions")
      .select(POSITION_DETAIL_SELECT)
      .eq("id", created.id)
      .single();
    if (readErr || !full) return apiError(readErr?.message ?? "Read failed", 500);

    return NextResponse.json({ position: mapPosition(full, 0) }, { status: 201 });
  } catch (error) {
    return apiUnexpected(error);
  }
}

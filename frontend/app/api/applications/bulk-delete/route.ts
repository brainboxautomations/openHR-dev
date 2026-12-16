import { NextResponse, type NextRequest } from "next/server";

import { apiError, apiUnexpected, requireUser } from "@/app/api/_helpers";
import { deleteApplications } from "@/app/api/applications/_delete";
import { bulkCandidateDeleteSchema } from "@/schemas/bulk-candidate-schema";
import type { BulkCandidateDeleteResult } from "@/types/api";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = await requireUser();
  if (ctx instanceof NextResponse) return ctx;
  const { supabase } = ctx;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("Invalid JSON body");
  }

  const parsed = bulkCandidateDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? "Invalid bulk delete", 422);
  }

  try {
    const result: BulkCandidateDeleteResult = await deleteApplications(
      supabase,
      parsed.data.applicationIds,
    );
    return NextResponse.json(result);
  } catch (error) {
    return apiUnexpected(error);
  }
}

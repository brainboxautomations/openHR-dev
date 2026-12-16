import type { SupabaseClient } from "@supabase/supabase-js";

import { CANDIDATE_NOT_FOUND } from "@/app/api/applications/_bulk";
import { batches } from "@/app/api/workers/orphan-cleanup/_run";
import { removeObjects, type StorageFolder } from "@/configurations/object-storage";
import {
  MissingServiceRoleKeyError,
  createSupabaseServiceClient,
} from "@/configurations/supabase-service-configuration";
import type { BulkCandidateFailure } from "@/types/api";
import type { Database, Json } from "@/types/database.types";

type Db = SupabaseClient<Database>;

export type StoredFile = { folder: StorageFolder; path: string };

export type CandidateDeletion = {
  deleted: string[];
  failures: BulkCandidateFailure[];
};

type DeletionTarget = {
  applicationId: string;
  personId: string;
  email: string | null;
};

type ApplicationFiles = {
  applicationId: string;
  documentId: string | null;
  file: StoredFile;
};

export const SCHEDULED_EMAIL_NOT_CANCELLED =
  "A scheduled email to this candidate could not be cancelled, so nothing was deleted. Try again.";

export const POSITION_DELETE_BATCH = 100;

const QUERY_BATCH = 100;

const LOG_PREFIX = "candidate-delete:";

export function documentFolder(kind: Database["public"]["Enums"]["document_kind"]): StorageFolder {
  return kind === "video" ? "videos" : "resumes";
}

export function answerFolder(questionType: string | null | undefined): StorageFolder | null {
  if (questionType === "video") return "videos";
  if (questionType === "file") return "resumes";
  return null;
}

export function uploadPathOf(value: Json | null): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const storagePath = value.storagePath;
  return typeof storagePath === "string" && storagePath.length > 0 ? storagePath : null;
}

export function attachmentPathsOf(attachments: Json): string[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.flatMap((attachment) => {
    if (!attachment || typeof attachment !== "object" || Array.isArray(attachment)) return [];
    return typeof attachment.path === "string" && attachment.path.length > 0
      ? [attachment.path]
      : [];
  });
}

export function filesByFolder(files: StoredFile[]): Map<StorageFolder, string[]> {
  const grouped = new Map<StorageFolder, Set<string>>();
  for (const { folder, path } of files) {
    const paths = grouped.get(folder) ?? new Set<string>();
    paths.add(path);
    grouped.set(folder, paths);
  }
  return new Map([...grouped].map(([folder, paths]) => [folder, [...paths]]));
}

function failEvery(applicationIds: string[], reason: string): BulkCandidateFailure[] {
  return applicationIds.map((applicationId) => ({ applicationId, reason }));
}

function nothingDeleted(error: string): string {
  return `Nothing was deleted: ${error}`;
}

function serviceClientOrNull(): Db | null {
  try {
    return createSupabaseServiceClient();
  } catch (error) {
    if (error instanceof MissingServiceRoleKeyError) {
      console.error(LOG_PREFIX, "SUPABASE_SERVICE_ROLE_KEY is not configured", error.message);
      return null;
    }
    throw error;
  }
}

async function readTargets(
  supabase: Db,
  applicationIds: string[],
): Promise<{ targets: DeletionTarget[]; missing: string[] } | { error: string }> {
  const found = new Map<string, DeletionTarget>();

  for (const chunk of batches(applicationIds, QUERY_BATCH)) {
    const { data, error } = await supabase
      .from("applications")
      .select("id, person_id, people(email)")
      .in("id", chunk);
    if (error) return { error: error.message };
    for (const row of data ?? []) {
      found.set(row.id, {
        applicationId: row.id,
        personId: row.person_id,
        email: row.people?.email ?? null,
      });
    }
  }

  return {
    targets: applicationIds.flatMap((id) => {
      const target = found.get(id);
      return target ? [target] : [];
    }),
    missing: applicationIds.filter((id) => !found.has(id)),
  };
}

async function cancelScheduledMessages(
  supabase: Db,
  owner: "application_id" | "person_id",
  ownerIds: string[],
): Promise<{ failedOwners: Set<string> } | { error: string }> {
  const failedOwners = new Set<string>();
  const now = new Date().toISOString();

  for (const chunk of batches(ownerIds, QUERY_BATCH)) {
    const { data, error } = await supabase
      .from("messages")
      .select("id, application_id, person_id")
      .eq("status", "scheduled")
      .eq("direction", "outbound")
      .in(owner, chunk);
    if (error) return { error: error.message };

    for (const message of data ?? []) {
      const { error: cancelError } = await supabase.rpc("cancel_scheduled_message", {
        p_id: message.id,
        p_now: now,
      });
      if (!cancelError) continue;
      const ownerId = owner === "application_id" ? message.application_id : message.person_id;
      if (ownerId) failedOwners.add(ownerId);
      console.error(
        LOG_PREFIX,
        "could not cancel scheduled message",
        message.id,
        cancelError.message,
      );
    }
  }

  return { failedOwners };
}

async function collectApplicationFiles(
  supabase: Db,
  applicationIds: string[],
): Promise<ApplicationFiles[] | { error: string }> {
  const files: ApplicationFiles[] = [];

  for (const chunk of batches(applicationIds, QUERY_BATCH)) {
    const { data: documents, error: documentsError } = await supabase
      .from("documents")
      .select("id, application_id, kind, storage_path")
      .in("application_id", chunk);
    if (documentsError) return { error: documentsError.message };

    for (const document of documents ?? []) {
      if (!document.application_id) continue;
      files.push({
        applicationId: document.application_id,
        documentId: document.id,
        file: { folder: documentFolder(document.kind), path: document.storage_path },
      });
    }

    const { data: responses, error: responsesError } = await supabase
      .from("questionnaire_responses")
      .select("application_id, answers(value, questions(type))")
      .in("application_id", chunk);
    if (responsesError) return { error: responsesError.message };

    for (const response of responses ?? []) {
      for (const answer of response.answers ?? []) {
        const folder = answerFolder(answer.questions?.type);
        const path = folder ? uploadPathOf(answer.value) : null;
        if (!folder || !path) continue;
        files.push({
          applicationId: response.application_id,
          documentId: null,
          file: { folder, path },
        });
      }
    }
  }

  return files;
}

async function deleteApplicationRows(
  supabase: Db,
  applicationIds: string[],
): Promise<BulkCandidateFailure[]> {
  const results = await Promise.all(
    applicationIds.map(async (applicationId) => {
      const { error } = await supabase.from("applications").delete().eq("id", applicationId);
      return error ? { applicationId, reason: error.message } : null;
    }),
  );
  return results.filter((failure): failure is BulkCandidateFailure => failure !== null);
}

async function deleteDocumentRows(supabase: Db, documentIds: string[]): Promise<void> {
  for (const chunk of batches(documentIds, QUERY_BATCH)) {
    const { error } = await supabase.from("documents").delete().in("id", chunk);
    if (error) console.error(LOG_PREFIX, "could not delete document rows", chunk, error.message);
  }
}

async function peopleWithoutApplications(supabase: Db, personIds: string[]): Promise<string[]> {
  const stillApplied = new Set<string>();

  for (const chunk of batches(personIds, QUERY_BATCH)) {
    const { data, error } = await supabase
      .from("applications")
      .select("person_id")
      .in("person_id", chunk);
    if (error) {
      console.error(LOG_PREFIX, "could not check for remaining applications", error.message);
      return [];
    }
    for (const row of data ?? []) stillApplied.add(row.person_id);
  }

  return personIds.filter((personId) => !stillApplied.has(personId));
}

async function collectPersonFiles(supabase: Db, personIds: string[]): Promise<StoredFile[]> {
  const files: StoredFile[] = [];

  for (const chunk of batches(personIds, QUERY_BATCH)) {
    const { data: documents, error: documentsError } = await supabase
      .from("documents")
      .select("kind, storage_path")
      .in("person_id", chunk);
    if (documentsError) {
      console.error(LOG_PREFIX, "could not list a person's documents", documentsError.message);
    }
    for (const document of documents ?? []) {
      files.push({ folder: documentFolder(document.kind), path: document.storage_path });
    }

    const { data: messages, error: messagesError } = await supabase
      .from("messages")
      .select("attachments")
      .in("person_id", chunk);
    if (messagesError) {
      console.error(LOG_PREFIX, "could not list a person's attachments", messagesError.message);
    }
    for (const message of messages ?? []) {
      for (const path of attachmentPathsOf(message.attachments)) {
        files.push({ folder: "message-attachments", path });
      }
    }
  }

  return files;
}

async function wipePeople(supabase: Db, personIds: string[]): Promise<StoredFile[]> {
  if (personIds.length === 0) return [];

  const cancelled = await cancelScheduledMessages(supabase, "person_id", personIds);
  if ("error" in cancelled) {
    console.error(LOG_PREFIX, "could not list a person's scheduled emails", cancelled.error);
  }

  const files = await collectPersonFiles(supabase, personIds);

  for (const chunk of batches(personIds, QUERY_BATCH)) {
    const { error } = await supabase.from("people").delete().in("id", chunk);
    if (error) {
      console.error(
        LOG_PREFIX,
        "removed from the position but the person was kept",
        chunk,
        error.message,
      );
    }
  }

  return files;
}

async function unreferencedUploads(paths: string[]): Promise<Set<string>> {
  const admin = serviceClientOrNull();
  if (!admin) return new Set();

  const unreferenced = new Set<string>();
  for (const chunk of batches(paths, QUERY_BATCH)) {
    const { data, error } = await admin.rpc("unreferenced_upload_paths", { p_paths: chunk });
    if (error) {
      console.error(LOG_PREFIX, "could not check uploads against the database", error.message);
      continue;
    }
    for (const path of data ?? []) unreferenced.add(path);
  }
  return unreferenced;
}

async function unreferencedAttachments(supabase: Db, paths: string[]): Promise<Set<string>> {
  const unreferenced = new Set<string>();
  for (const path of paths) {
    const { count, error } = await supabase
      .from("messages")
      .select("id", { count: "exact", head: true })
      .contains("attachments", JSON.stringify([{ path }]));
    if (error) {
      console.error(
        LOG_PREFIX,
        "could not check an attachment against the database",
        error.message,
      );
      continue;
    }
    if (count === 0) unreferenced.add(path);
  }
  return unreferenced;
}

async function deletableFiles(
  supabase: Db,
  folder: StorageFolder,
  paths: string[],
): Promise<string[]> {
  const unreferenced =
    folder === "message-attachments"
      ? await unreferencedAttachments(supabase, paths)
      : await unreferencedUploads(paths);
  return paths.filter((path) => unreferenced.has(path));
}

async function removeStoredFiles(supabase: Db, files: StoredFile[]): Promise<void> {
  for (const [folder, paths] of filesByFolder(files)) {
    const deletable = await deletableFiles(supabase, folder, paths);
    if (deletable.length === 0) continue;
    try {
      const { removed, error } = await removeObjects(folder, deletable);
      if (error) console.error(LOG_PREFIX, `could not remove every file from ${folder}`, error);
      const kept = deletable.filter((path) => !removed.includes(path));
      if (kept.length > 0) console.error(LOG_PREFIX, `files left in ${folder}`, kept);
    } catch (error) {
      console.error(
        LOG_PREFIX,
        `could not remove files from ${folder}`,
        error instanceof Error ? error.message : error,
        deletable,
      );
    }
  }
}

async function resetApplyLimit(emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const admin = serviceClientOrNull();
  if (!admin) return;

  for (const chunk of batches(emails, QUERY_BATCH)) {
    const { error } = await admin
      .from("public_submission_attempts")
      .delete()
      .eq("kind", "apply")
      .in("email", chunk);
    if (error) console.error(LOG_PREFIX, "could not reset the apply limit", error.message);
  }
}

function unique(values: (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

export async function deleteApplications(
  supabase: Db,
  applicationIds: string[],
): Promise<CandidateDeletion> {
  const requested = unique(applicationIds);

  const read = await readTargets(supabase, requested);
  if ("error" in read)
    return { deleted: [], failures: failEvery(requested, nothingDeleted(read.error)) };

  const failures = failEvery(read.missing, CANDIDATE_NOT_FOUND);
  const targetIds = read.targets.map((target) => target.applicationId);

  const cancelled = await cancelScheduledMessages(supabase, "application_id", targetIds);
  if ("error" in cancelled) {
    return {
      deleted: [],
      failures: [...failures, ...failEvery(targetIds, nothingDeleted(cancelled.error))],
    };
  }

  const cancellable = targetIds.filter((id) => !cancelled.failedOwners.has(id));
  failures.push(
    ...failEvery(
      targetIds.filter((id) => cancelled.failedOwners.has(id)),
      SCHEDULED_EMAIL_NOT_CANCELLED,
    ),
  );

  const applicationFiles = await collectApplicationFiles(supabase, cancellable);
  if ("error" in applicationFiles) {
    return {
      deleted: [],
      failures: [...failures, ...failEvery(cancellable, nothingDeleted(applicationFiles.error))],
    };
  }

  const deleteFailures = await deleteApplicationRows(supabase, cancellable);
  failures.push(...deleteFailures);

  const failedIds = new Set(deleteFailures.map((failure) => failure.applicationId));
  const deletedIds = new Set(cancellable.filter((id) => !failedIds.has(id)));
  const deletedTargets = read.targets.filter((target) => deletedIds.has(target.applicationId));
  const deletedFiles = applicationFiles.filter((entry) => deletedIds.has(entry.applicationId));

  await deleteDocumentRows(supabase, unique(deletedFiles.map((entry) => entry.documentId)));

  const orphanedPeople = await peopleWithoutApplications(
    supabase,
    unique(deletedTargets.map((target) => target.personId)),
  );
  const personFiles = await wipePeople(supabase, orphanedPeople);

  await removeStoredFiles(supabase, [...deletedFiles.map((entry) => entry.file), ...personFiles]);
  await resetApplyLimit(unique(deletedTargets.map((target) => target.email)));

  return { deleted: [...deletedIds], failures };
}

export async function deleteEveryApplicationOnPosition(
  supabase: Db,
  positionId: string,
): Promise<{ error: string } | null> {
  const attempted = new Set<string>();

  for (;;) {
    const { data, error } = await supabase
      .from("applications")
      .select("id")
      .eq("position_id", positionId)
      .order("id")
      .limit(POSITION_DELETE_BATCH);
    if (error) return { error: error.message };

    const ids = (data ?? []).map((row) => row.id);
    if (ids.length === 0) return null;
    if (ids.some((id) => attempted.has(id))) {
      return { error: "Some candidates could not be deleted, so the position was kept." };
    }
    ids.forEach((id) => attempted.add(id));

    const { failures } = await deleteApplications(supabase, ids);
    const blocking = failures.filter((failure) => failure.reason !== CANDIDATE_NOT_FOUND);
    if (blocking.length > 0) {
      return {
        error: `${blocking.length} ${blocking.length === 1 ? "candidate" : "candidates"} could not be deleted, so the position was kept: ${blocking[0]!.reason}`,
      };
    }
  }
}

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => {
  const { cookieJar } = await import("./_cookie-jar");
  return { cookies: async () => cookieJar };
});

vi.mock("@/configurations/object-storage", async () => {
  const { fakeObjectStorage } = await import("./_object-storage-mock");
  return fakeObjectStorage;
});

vi.mock("@/configurations/email-transport", async () => {
  const { fakeTransport, FakeEmailSendError } = await import("./_email-transport-mock");
  return {
    EmailSendError: FakeEmailSendError,
    getEmailTransport: () => fakeTransport,
  };
});

vi.mock("@/configurations/supabase-service-configuration", async () => {
  const { getServiceClient } = await import("./_service-client");
  return {
    MissingServiceRoleKeyError: class MissingServiceRoleKeyError extends Error {},
    createSupabaseServiceClient: () => getServiceClient(),
  };
});

import type { SupabaseClient } from "@supabase/supabase-js";

import { DELETE as deletePosition } from "@/app/api/positions/[id]/route";
import { POST as sendMessage } from "@/app/api/messages/route";
import { runDueScheduledMessages } from "@/app/api/workers/scheduled-actions/_run-messages";
import { putObject } from "@/configurations/object-storage";
import type { Message } from "@/types/api";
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
import { resetTransport, sentEmails } from "./_email-transport-mock";
import { storedObject } from "./_object-storage-mock";
import { setServiceClient } from "./_service-client";
import { serviceRoleClient } from "./_service-role-client";

const POSITIONS = "http://localhost:3000/api/positions";
const MESSAGES = "http://localhost:3000/api/messages";

const MINUTE = 60_000;

type Candidate = { personId: string; applicationId: string; email: string };

let session: L3Session;
let sessionCookies: { name: string; value: string }[];
let admin: SupabaseClient<Database>;
const positionIds: string[] = [];
const personIds: string[] = [];
const emails: string[] = [];

async function newPosition(): Promise<{ positionId: string; stageIds: string[] }> {
  const suffix = crypto.randomUUID();
  const { data: position, error } = await session.supabase
    .from("positions")
    .insert({ title: `L3 Delete Position ${suffix}`, slug: `l3-delete-${suffix}`, status: "open" })
    .select("id")
    .single();
  if (error || !position) throw new Error(`seed position: ${error?.message}`);
  positionIds.push(position.id);

  const { data: stages, error: stageError } = await session.supabase
    .from("position_stages")
    .insert([
      { position_id: position.id, name: "Applied", sort_order: 1 },
      { position_id: position.id, name: "Hired", sort_order: 2 },
    ])
    .select("id");
  if (stageError || !stages) throw new Error(`seed stages: ${stageError?.message}`);

  return { positionId: position.id, stageIds: stages.map((stage) => stage.id) };
}

async function newCandidate(positionId: string): Promise<Candidate> {
  const email = `l3-delete-${crypto.randomUUID()}@example.com`;
  const { data: person, error: personError } = await session.supabase
    .from("people")
    .insert({ first_name: "Amara", last_name: "Okafor", email })
    .select("id")
    .single();
  if (personError || !person) throw new Error(`seed person: ${personError?.message}`);
  personIds.push(person.id);
  emails.push(email);

  const applicationId = await addApplication(person.id, positionId);
  return { personId: person.id, applicationId, email };
}

async function addApplication(personId: string, positionId: string): Promise<string> {
  const { data, error } = await session.supabase
    .from("applications")
    .insert({ person_id: personId, position_id: positionId })
    .select("id")
    .single();
  if (error || !data) throw new Error(`seed application: ${error?.message}`);
  return data.id;
}

async function uploadResume(
  candidate: Candidate,
  positionId: string,
): Promise<{ folder: "resumes"; path: string }> {
  const path = `applications/${positionId}/${crypto.randomUUID()}-cv.pdf`;
  await putObject("resumes", path, new Uint8Array([1, 2, 3]), "application/pdf");
  const { error } = await session.supabase.from("documents").insert({
    person_id: candidate.personId,
    application_id: candidate.applicationId,
    kind: "resume",
    storage_path: path,
  });
  if (error) throw new Error(`seed document: ${error.message}`);
  return { folder: "resumes", path };
}

async function scheduleDueMessage(applicationId: string): Promise<Message> {
  const response = await sendMessage(
    jsonRequest(MESSAGES, "POST", {
      applicationId,
      subject: "Interview with {{candidate.first_name}}",
      body: "Hi {{candidate.first_name}}, we would like to meet.",
      scheduledFor: new Date(Date.now() + 30 * MINUTE).toISOString(),
    }),
  );
  const body = (await response.json()) as { message?: Message; error?: string };
  if (!body.message) throw new Error(`schedule: ${response.status} ${body.error}`);

  const { error } = await session.supabase
    .from("messages")
    .update({ scheduled_for: new Date(Date.now() - MINUTE).toISOString() })
    .eq("id", body.message.id);
  if (error) throw new Error(`make due: ${error.message}`);
  return body.message;
}

async function runDelete(positionId: string) {
  const response = await deletePosition(
    jsonRequest(`${POSITIONS}/${positionId}`, "DELETE", {}),
    routeParams({ id: positionId }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function exists(table: "people" | "applications" | "positions", id: string) {
  const { data } = await session.supabase.from(table).select("id").eq("id", id).maybeSingle();
  return data !== null;
}

beforeAll(async () => {
  session = await signInTestUser();
  sessionCookies = currentCookies();
  admin = serviceRoleClient();
  setServiceClient(admin);
});

beforeEach(() => {
  resetTransport();
});

afterEach(() => {
  restoreSession(sessionCookies);
});

afterAll(async () => {
  restoreSession(sessionCookies);
  await session.supabase.from("messages").delete().in("person_id", personIds);
  await session.supabase.from("positions").delete().in("id", positionIds);
  await session.supabase.from("people").delete().in("id", personIds);
  await admin.from("public_submission_attempts").delete().in("email", emails);
});

describe("deleting a position is auth-gated and validated", () => {
  it("401s without a session", async () => {
    signOutForRequest();
    const { status } = await runDelete(crypto.randomUUID());
    expect(status).toBe(401);
  });

  it("404s a position that does not exist", async () => {
    const { status } = await runDelete(crypto.randomUUID());
    expect(status).toBe(404);
  });

  it("422s an id that is not a uuid", async () => {
    const { status } = await runDelete("nope");
    expect(status).toBe(422);
  });
});

describe("deleting a position with no candidates", () => {
  it("removes the position and its stages", async () => {
    const { positionId, stageIds } = await newPosition();

    const { status, body } = await runDelete(positionId);

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(await exists("positions", positionId)).toBe(false);
    const { count } = await session.supabase
      .from("position_stages")
      .select("id", { count: "exact", head: true })
      .in("id", stageIds);
    expect(count).toBe(0);
  });
});

describe("deleting a position with candidates", () => {
  it("deletes every candidate the way a single delete does, then the position", async () => {
    const { positionId } = await newPosition();
    const onlyHere = await newCandidate(positionId);
    const alsoElsewhere = await newCandidate(positionId);
    const { positionId: otherPositionId } = await newPosition();
    const otherApplicationId = await addApplication(alsoElsewhere.personId, otherPositionId);

    const resume = await uploadResume(onlyHere, positionId);
    const message = await scheduleDueMessage(alsoElsewhere.applicationId);

    for (const email of [onlyHere.email, alsoElsewhere.email]) {
      const { error } = await admin.rpc("register_public_submission", {
        p_kind: "apply",
        p_ip: `l3-${crypto.randomUUID()}`,
        p_email: email,
        p_now: new Date().toISOString(),
      });
      expect(error).toBeNull();
    }

    const { status } = await runDelete(positionId);
    expect(status).toBe(200);

    expect(await exists("positions", positionId)).toBe(false);
    expect(await exists("applications", onlyHere.applicationId)).toBe(false);
    expect(await exists("applications", alsoElsewhere.applicationId)).toBe(false);

    expect(await exists("people", onlyHere.personId)).toBe(false);
    expect(await exists("people", alsoElsewhere.personId)).toBe(true);
    expect(await exists("applications", otherApplicationId)).toBe(true);

    expect(storedObject(resume.folder, resume.path)).toBeUndefined();

    const { data: row } = await session.supabase
      .from("messages")
      .select("status")
      .eq("id", message.id)
      .single();
    expect(row?.status).toBe("cancelled");
    await runDueScheduledMessages(session.supabase, { now: new Date() });
    expect(sentEmails().filter((email) => email.to === alsoElsewhere.email)).toHaveLength(0);

    const { count } = await admin
      .from("public_submission_attempts")
      .select("id", { count: "exact", head: true })
      .eq("kind", "apply")
      .in("email", [onlyHere.email, alsoElsewhere.email]);
    expect(count).toBe(0);
  });
});

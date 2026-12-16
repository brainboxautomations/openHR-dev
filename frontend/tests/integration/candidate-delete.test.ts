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

import { DELETE as deleteCandidate } from "@/app/api/applications/[id]/route";
import { POST as bulkDelete } from "@/app/api/applications/bulk-delete/route";
import { POST as sendMessage } from "@/app/api/messages/route";
import { runDueScheduledMessages } from "@/app/api/workers/scheduled-actions/_run-messages";
import { putObject } from "@/configurations/object-storage";
import type { BulkCandidateDeleteResult, Message } from "@/types/api";
import type { Database } from "@/types/database.types";
import {
  currentCookies,
  jsonRequest,
  restoreSession,
  routeParams,
  seedCandidate,
  signInTestUser,
  signOutForRequest,
  type Fixture,
  type L3Session,
} from "./_harness";
import { resetTransport, sentEmails } from "./_email-transport-mock";
import { storedObject } from "./_object-storage-mock";
import { setServiceClient } from "./_service-client";
import { serviceRoleClient } from "./_service-role-client";

const APPLICATIONS = "http://localhost:3000/api/applications";
const MESSAGES = "http://localhost:3000/api/messages";

const MINUTE = 60_000;

let session: L3Session;
let sessionCookies: { name: string; value: string }[];
let admin: SupabaseClient<Database>;
const fixtures: Fixture[] = [];
const extraPositionIds: string[] = [];

async function newCandidate() {
  const fixture = await seedCandidate(session.supabase);
  fixtures.push(fixture);
  return fixture;
}

async function applyElsewhere(personId: string): Promise<string> {
  const suffix = crypto.randomUUID();
  const { data: position, error: positionError } = await session.supabase
    .from("positions")
    .insert({ title: `L3 Second Position ${suffix}`, slug: `l3-second-${suffix}` })
    .select("id")
    .single();
  if (positionError || !position) throw new Error(`seed position: ${positionError?.message}`);
  extraPositionIds.push(position.id);

  const { data: application, error: applicationError } = await session.supabase
    .from("applications")
    .insert({ person_id: personId, position_id: position.id })
    .select("id")
    .single();
  if (applicationError || !application) {
    throw new Error(`seed application: ${applicationError?.message}`);
  }
  return application.id;
}

async function uploadDocument(
  fixture: { personId: string; positionId: string },
  applicationId: string,
  kind: "resume" | "video",
): Promise<{ folder: "resumes" | "videos"; path: string }> {
  const folder = kind === "video" ? "videos" : "resumes";
  const path = `applications/${fixture.positionId}/${crypto.randomUUID()}-${kind}.bin`;
  await putObject(folder, path, new Uint8Array([1, 2, 3]), "application/octet-stream");

  const { error } = await session.supabase.from("documents").insert({
    person_id: fixture.personId,
    application_id: applicationId,
    kind,
    storage_path: path,
    filename: `${kind}.bin`,
  });
  if (error) throw new Error(`seed document: ${error.message}`);
  return { folder, path };
}

async function scheduleDueMessage(fixture: Fixture): Promise<Message> {
  const response = await sendMessage(
    jsonRequest(MESSAGES, "POST", {
      applicationId: fixture.applicationId,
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

async function runDelete(applicationId: string) {
  const response = await deleteCandidate(
    jsonRequest(`${APPLICATIONS}/${applicationId}`, "DELETE", {}),
    routeParams({ id: applicationId }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function runBulkDelete(body: unknown) {
  const response = await bulkDelete(jsonRequest(`${APPLICATIONS}/bulk-delete`, "POST", body));
  return {
    status: response.status,
    body: (await response.json()) as Partial<BulkCandidateDeleteResult> & { error?: string },
  };
}

async function exists(table: "people" | "applications" | "messages", id: string) {
  const { data } = await session.supabase.from(table).select("id").eq("id", id).maybeSingle();
  return data !== null;
}

async function exhaustApplyLimit(email: string): Promise<string | null> {
  let refusedBy: string | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data, error } = await admin.rpc("register_public_submission", {
      p_kind: "apply",
      p_ip: `l3-${crypto.randomUUID()}`,
      p_email: email,
      p_now: new Date().toISOString(),
    });
    if (error) throw new Error(`register attempt: ${error.message}`);
    refusedBy = data;
  }
  return refusedBy;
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
  for (const fixture of fixtures) await fixture.cleanup();
  if (extraPositionIds.length > 0) {
    await session.supabase.from("positions").delete().in("id", extraPositionIds);
  }
  const emails = fixtures.map((fixture) => fixture.email);
  if (emails.length > 0) {
    await admin.from("public_submission_attempts").delete().in("email", emails);
  }
});

describe("deleting a candidate is auth-gated and validated", () => {
  it("401s a delete without a session", async () => {
    signOutForRequest();
    const { status } = await runDelete(crypto.randomUUID());
    expect(status).toBe(401);
  });

  it("401s a bulk delete without a session", async () => {
    signOutForRequest();
    const { status } = await runBulkDelete({ applicationIds: [crypto.randomUUID()] });
    expect(status).toBe(401);
  });

  it("404s a candidate that does not exist", async () => {
    const { status } = await runDelete(crypto.randomUUID());
    expect(status).toBe(404);
  });

  it("422s an id that is not a uuid", async () => {
    const { status } = await runDelete("nope");
    expect(status).toBe(422);
  });

  it("422s an empty bulk selection", async () => {
    const { status } = await runBulkDelete({ applicationIds: [] });
    expect(status).toBe(422);
  });
});

describe("deleting a candidate stops their scheduled email", () => {
  it("cancels the message, so the worker does not send it, when the person stays", async () => {
    const fixture = await newCandidate();
    await applyElsewhere(fixture.personId);
    const message = await scheduleDueMessage(fixture);

    const { status } = await runDelete(fixture.applicationId);
    expect(status).toBe(200);

    const { data: row } = await session.supabase
      .from("messages")
      .select("status, cancelled_at")
      .eq("id", message.id)
      .single();
    expect(row?.status).toBe("cancelled");
    expect(row?.cancelled_at).not.toBeNull();

    await runDueScheduledMessages(session.supabase, { now: new Date() });
    expect(sentEmails().filter((email) => email.to === fixture.email)).toHaveLength(0);
  });

  it("leaves nothing for the worker to send when the person is wiped", async () => {
    const fixture = await newCandidate();
    const message = await scheduleDueMessage(fixture);

    const { status } = await runDelete(fixture.applicationId);
    expect(status).toBe(200);
    expect(await exists("messages", message.id)).toBe(false);

    await runDueScheduledMessages(session.supabase, { now: new Date() });
    expect(sentEmails().filter((email) => email.to === fixture.email)).toHaveLength(0);
  });
});

describe("deleting a candidate removes them from this position only", () => {
  it("keeps the person and their other application", async () => {
    const fixture = await newCandidate();
    const otherApplicationId = await applyElsewhere(fixture.personId);

    const { status, body } = await runDelete(fixture.applicationId);

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(await exists("applications", fixture.applicationId)).toBe(false);
    expect(await exists("applications", otherApplicationId)).toBe(true);
    expect(await exists("people", fixture.personId)).toBe(true);
  });

  it("wipes the person when it was their last application", async () => {
    const fixture = await newCandidate();

    const { status } = await runDelete(fixture.applicationId);

    expect(status).toBe(200);
    expect(await exists("applications", fixture.applicationId)).toBe(false);
    expect(await exists("people", fixture.personId)).toBe(false);
  });
});

describe("deleting a candidate removes their files", () => {
  it("deletes this application's files and keeps the person's other ones", async () => {
    const fixture = await newCandidate();
    const otherApplicationId = await applyElsewhere(fixture.personId);
    const resume = await uploadDocument(fixture, fixture.applicationId, "resume");
    const video = await uploadDocument(fixture, fixture.applicationId, "video");
    const otherResume = await uploadDocument(fixture, otherApplicationId, "resume");

    const { status } = await runDelete(fixture.applicationId);
    expect(status).toBe(200);

    expect(storedObject(resume.folder, resume.path)).toBeUndefined();
    expect(storedObject(video.folder, video.path)).toBeUndefined();
    expect(storedObject(otherResume.folder, otherResume.path)).toBeDefined();

    const { data: documents } = await session.supabase
      .from("documents")
      .select("storage_path")
      .eq("person_id", fixture.personId);
    expect((documents ?? []).map((document) => document.storage_path)).toEqual([otherResume.path]);
  });

  it("deletes every file when the person is wiped", async () => {
    const fixture = await newCandidate();
    const resume = await uploadDocument(fixture, fixture.applicationId, "resume");

    const { status } = await runDelete(fixture.applicationId);
    expect(status).toBe(200);

    expect(storedObject(resume.folder, resume.path)).toBeUndefined();
    const { count } = await session.supabase
      .from("documents")
      .select("id", { count: "exact", head: true })
      .eq("person_id", fixture.personId);
    expect(count).toBe(0);
  });
});

describe("deleting a candidate lets the same email apply again", () => {
  it("clears that email's apply attempts", async () => {
    const fixture = await newCandidate();
    expect(await exhaustApplyLimit(fixture.email)).toBe("email");

    const { status } = await runDelete(fixture.applicationId);
    expect(status).toBe(200);

    const { count } = await admin
      .from("public_submission_attempts")
      .select("id", { count: "exact", head: true })
      .eq("kind", "apply")
      .eq("email", fixture.email);
    expect(count).toBe(0);

    const { data: refusedBy } = await admin.rpc("register_public_submission", {
      p_kind: "apply",
      p_ip: `l3-${crypto.randomUUID()}`,
      p_email: fixture.email,
      p_now: new Date().toISOString(),
    });
    expect(refusedBy).toBeNull();
  });
});

describe("bulk delete", () => {
  it("deletes every selected candidate and reports the missing ones by id", async () => {
    const first = await newCandidate();
    const second = await newCandidate();
    const missing = crypto.randomUUID();

    const { status, body } = await runBulkDelete({
      applicationIds: [first.applicationId, second.applicationId, missing],
    });

    expect(status).toBe(200);
    expect(body.deleted?.slice().sort()).toEqual(
      [first.applicationId, second.applicationId].sort(),
    );
    expect(body.failures).toEqual([{ applicationId: missing, reason: "Candidate not found" }]);
    expect(await exists("people", first.personId)).toBe(false);
    expect(await exists("people", second.personId)).toBe(false);
  });
});

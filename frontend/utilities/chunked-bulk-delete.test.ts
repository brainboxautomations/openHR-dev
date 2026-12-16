import { describe, expect, it, vi } from "vitest";

import {
  BULK_DELETE_NOT_DELETED,
  BULK_DELETE_UNCERTAIN,
  deleteInChunks,
} from "@/utilities/chunked-bulk-delete";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `app-${i + 1}`);

describe("deleteInChunks", () => {
  it("deletes a large selection a few at a time, one request after another", async () => {
    const remove = vi.fn(async (chunk: string[]) => ({ deleted: chunk, failures: [] }));

    const result = await deleteInChunks(ids(60), remove, { chunkSize: 25 });

    expect(remove.mock.calls.map(([chunk]) => chunk.length)).toEqual([25, 25, 10]);
    expect(result.deleted).toEqual(ids(60));
    expect(result.failures).toEqual([]);
  });

  it("keeps the failures the server reports for individual candidates", async () => {
    const remove = vi.fn(async (chunk: string[]) => ({
      deleted: chunk.slice(1),
      failures: [{ applicationId: chunk[0]!, reason: "Candidate not found" }],
    }));

    const result = await deleteInChunks(ids(4), remove, { chunkSize: 2 });

    expect(result.deleted).toEqual(["app-2", "app-4"]);
    expect(result.failures.map((f) => f.applicationId)).toEqual(["app-1", "app-3"]);
  });

  it("flags only a failed request's candidates as uncertain and carries on", async () => {
    const remove = vi
      .fn<(chunk: string[]) => Promise<{ deleted: string[]; failures: never[] }>>()
      .mockResolvedValueOnce({ deleted: ["app-1", "app-2"], failures: [] })
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ deleted: ["app-5"], failures: [] });

    const result = await deleteInChunks(ids(5), remove, { chunkSize: 2 });

    expect(result.deleted).toEqual(["app-1", "app-2", "app-5"]);
    expect(result.failures).toEqual([
      { applicationId: "app-3", reason: BULK_DELETE_UNCERTAIN },
      { applicationId: "app-4", reason: BULK_DELETE_UNCERTAIN },
    ]);
  });

  it("reports a request turned down up front as one error", async () => {
    const refused = new Error("Select at least one candidate");
    const remove = vi.fn().mockRejectedValue(refused);

    await expect(
      deleteInChunks(ids(30), remove, { chunkSize: 25, isRejection: () => true }),
    ).rejects.toBe(refused);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("marks a later turned-down request as not deleted", async () => {
    const remove = vi
      .fn<(chunk: string[]) => Promise<{ deleted: string[]; failures: never[] }>>()
      .mockResolvedValueOnce({ deleted: ["app-1"], failures: [] })
      .mockRejectedValueOnce(new Error("refused"));

    const result = await deleteInChunks(ids(2), remove, {
      chunkSize: 1,
      isRejection: () => true,
    });

    expect(result.failures).toEqual([{ applicationId: "app-2", reason: BULK_DELETE_NOT_DELETED }]);
  });
});

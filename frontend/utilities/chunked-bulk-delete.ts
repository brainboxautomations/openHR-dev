import type { BulkCandidateDeleteResult } from "@/types/api";
import { chunk } from "@/utilities/chunked-bulk-send";

export const BULK_DELETE_CHUNK_SIZE = 25;

export const BULK_DELETE_UNCERTAIN =
  "The request for this candidate failed, so they may or may not have been deleted. Refresh the board to check.";

export const BULK_DELETE_NOT_DELETED = "Not deleted: the server turned this request down.";

export type ChunkedDeleteOptions = {
  chunkSize?: number;
  isRejection?: (error: unknown) => boolean;
};

export async function deleteInChunks(
  applicationIds: string[],
  remove: (chunkIds: string[]) => Promise<BulkCandidateDeleteResult>,
  { chunkSize = BULK_DELETE_CHUNK_SIZE, isRejection = () => false }: ChunkedDeleteOptions = {},
): Promise<BulkCandidateDeleteResult> {
  const result: BulkCandidateDeleteResult = { deleted: [], failures: [] };

  for (const [index, ids] of chunk(applicationIds, chunkSize).entries()) {
    try {
      const partial = await remove(ids);
      result.deleted.push(...partial.deleted);
      result.failures.push(...partial.failures);
    } catch (error) {
      const rejected = isRejection(error);
      if (rejected && index === 0) throw error;
      const reason = rejected ? BULK_DELETE_NOT_DELETED : BULK_DELETE_UNCERTAIN;
      result.failures.push(...ids.map((applicationId) => ({ applicationId, reason })));
    }
  }

  return result;
}

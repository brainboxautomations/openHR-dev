import { describe, expect, it } from "vitest";

import {
  answerFolder,
  attachmentPathsOf,
  documentFolder,
  filesByFolder,
  uploadPathOf,
} from "@/app/api/applications/_delete";

const UPLOAD =
  "applications/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222-cv.pdf";

describe("documentFolder", () => {
  it("keeps videos in the videos folder and everything else with resumes", () => {
    expect(documentFolder("video")).toBe("videos");
    expect(documentFolder("resume")).toBe("resumes");
    expect(documentFolder("other")).toBe("resumes");
  });
});

describe("answerFolder", () => {
  it("knows where file and video answers are uploaded", () => {
    expect(answerFolder("video")).toBe("videos");
    expect(answerFolder("file")).toBe("resumes");
  });

  it("never treats a typed answer as a file", () => {
    expect(answerFolder("short_text")).toBeNull();
    expect(answerFolder("long_text")).toBeNull();
    expect(answerFolder(null)).toBeNull();
    expect(answerFolder(undefined)).toBeNull();
  });
});

describe("uploadPathOf", () => {
  it("reads the path from an uploaded answer", () => {
    expect(uploadPathOf({ source: "upload", storagePath: UPLOAD, filename: "cv.pdf" })).toBe(
      UPLOAD,
    );
  });

  it("reads the bare path an answer stored before 0007", () => {
    expect(uploadPathOf(UPLOAD)).toBe(UPLOAD);
  });

  it("finds no file in a pasted video link", () => {
    expect(uploadPathOf({ source: "link", url: "https://youtu.be/abc" })).toBeNull();
  });

  it("finds no file in an empty or missing value", () => {
    expect(uploadPathOf("")).toBeNull();
    expect(uploadPathOf(null)).toBeNull();
    expect(uploadPathOf({ storagePath: "" })).toBeNull();
    expect(uploadPathOf(["a", "b"])).toBeNull();
  });
});

describe("attachmentPathsOf", () => {
  it("lists the stored path of every attachment", () => {
    expect(
      attachmentPathsOf([
        { path: "outbound/user/1-offer.pdf", filename: "offer.pdf" },
        { path: "inbound/email/2-reply.png", filename: "reply.png" },
      ]),
    ).toEqual(["outbound/user/1-offer.pdf", "inbound/email/2-reply.png"]);
  });

  it("skips anything that is not a stored attachment", () => {
    expect(attachmentPathsOf([{ filename: "lost.pdf" }, null, "text", { path: "" }])).toEqual([]);
    expect(attachmentPathsOf({})).toEqual([]);
    expect(attachmentPathsOf(null)).toEqual([]);
  });
});

describe("filesByFolder", () => {
  it("groups files by folder and lists each path once", () => {
    const grouped = filesByFolder([
      { folder: "resumes", path: UPLOAD },
      { folder: "videos", path: "applications/p/v.webm" },
      { folder: "resumes", path: UPLOAD },
    ]);

    expect(grouped.get("resumes")).toEqual([UPLOAD]);
    expect(grouped.get("videos")).toEqual(["applications/p/v.webm"]);
    expect(grouped.has("message-attachments")).toBe(false);
  });
});

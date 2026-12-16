import { describe, expect, it } from "vitest";

import {
  canConfirmPositionDelete,
  needsTypedConfirmation,
  positionDeleteDescription,
  typedTitleMatches,
} from "@/utilities/position-delete";

describe("needsTypedConfirmation", () => {
  it("lets an empty position go with a plain confirm", () => {
    expect(needsTypedConfirmation(0)).toBe(false);
  });

  it("asks for the title once candidates would be deleted", () => {
    expect(needsTypedConfirmation(1)).toBe(true);
    expect(needsTypedConfirmation(240)).toBe(true);
  });
});

describe("typedTitleMatches", () => {
  it("accepts the title typed exactly", () => {
    expect(typedTitleMatches("Growth Engineer", "Growth Engineer")).toBe(true);
  });

  it("forgives stray spaces at either end", () => {
    expect(typedTitleMatches("  Growth Engineer ", "Growth Engineer")).toBe(true);
  });

  it("refuses a different case, a partial title or nothing", () => {
    expect(typedTitleMatches("growth engineer", "Growth Engineer")).toBe(false);
    expect(typedTitleMatches("Growth", "Growth Engineer")).toBe(false);
    expect(typedTitleMatches("", "Growth Engineer")).toBe(false);
  });
});

describe("canConfirmPositionDelete", () => {
  it("allows an empty position whatever was typed", () => {
    expect(canConfirmPositionDelete(0, "", "Growth Engineer")).toBe(true);
  });

  it("holds a position with candidates until the title matches", () => {
    expect(canConfirmPositionDelete(3, "Growth Engineer", "Growth Engineer")).toBe(true);
    expect(canConfirmPositionDelete(3, "Growth Enginee", "Growth Engineer")).toBe(false);
  });
});

describe("positionDeleteDescription", () => {
  it("says an empty position takes only its own setup with it", () => {
    expect(positionDeleteDescription(0)).toContain("It has no candidates.");
  });

  it("names how many candidates go with it", () => {
    expect(positionDeleteDescription(1)).toContain("its 1 candidate,");
    expect(positionDeleteDescription(12)).toContain("all 12 of its candidates");
    expect(positionDeleteDescription(12)).toContain("can't be undone");
  });
});

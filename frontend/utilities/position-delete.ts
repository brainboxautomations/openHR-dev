export function needsTypedConfirmation(candidateCount: number): boolean {
  return candidateCount > 0;
}

export function typedTitleMatches(typed: string, title: string): boolean {
  return typed.trim() === title.trim();
}

export function canConfirmPositionDelete(
  candidateCount: number,
  typed: string,
  title: string,
): boolean {
  return !needsTypedConfirmation(candidateCount) || typedTitleMatches(typed, title);
}

export function positionDeleteDescription(candidateCount: number): string {
  if (!needsTypedConfirmation(candidateCount)) {
    return "It has no candidates. Its stages and stage actions are deleted with it. This can't be undone.";
  }
  const candidates =
    candidateCount === 1 ? "its 1 candidate" : `all ${candidateCount} of its candidates`;
  return `This permanently deletes the position and ${candidates}, with their files, notes and questionnaire answers, and cancels any email still scheduled for them. Anyone with no other application is removed entirely. This can't be undone.`;
}

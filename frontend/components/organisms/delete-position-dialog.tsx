"use client";

import { useState } from "react";

import type { PositionListItem } from "@/types/api";
import {
  canConfirmPositionDelete,
  needsTypedConfirmation,
  positionDeleteDescription,
} from "@/utilities/position-delete";
import { Input, Label } from "@/components/atoms/input";
import { ConfirmDialog } from "@/components/molecules/confirm-dialog";
import { ErrorAlert } from "@/components/molecules/error-alert";

type DeletePositionDialogProps = {
  position: PositionListItem | null;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

const TYPED_TITLE_INPUT_ID = "delete-position-typed-title";

export function DeletePositionDialog({
  position,
  pending,
  error,
  onConfirm,
  onCancel,
}: DeletePositionDialogProps) {
  const [typed, setTyped] = useState("");

  const title = position?.title ?? "";
  const candidateCount = position?.candidateCount ?? 0;
  const askForTitle = needsTypedConfirmation(candidateCount);

  return (
    <ConfirmDialog
      open={position !== null}
      title={`Delete “${title}”?`}
      description={positionDeleteDescription(candidateCount)}
      confirmLabel="Delete position"
      danger
      loading={pending}
      confirmDisabled={!canConfirmPositionDelete(candidateCount, typed, title)}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {askForTitle && (
        <div className="mt-3.5">
          <Label htmlFor={TYPED_TITLE_INPUT_ID}>
            Type <span className="font-semibold text-slate-900">{title}</span> to confirm
          </Label>
          <Input
            id={TYPED_TITLE_INPUT_ID}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            disabled={pending}
          />
        </div>
      )}
      {error && (
        <ErrorAlert className="mt-3.5" title="Couldn’t delete this position" message={error} />
      )}
    </ConfirmDialog>
  );
}

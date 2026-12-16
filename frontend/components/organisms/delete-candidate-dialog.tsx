"use client";

import { ConfirmDialog } from "@/components/molecules/confirm-dialog";
import { ErrorAlert } from "@/components/molecules/error-alert";

type DeleteCandidateDialogProps = {
  open: boolean;
  candidateName: string;
  positionTitle: string;
  hasOtherApplications: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

function whatIsDeleted(positionTitle: string, hasOtherApplications: boolean): string {
  const application = `This permanently deletes their application to ${positionTitle}, with its files, notes and questionnaire answers, and cancels any email still scheduled for them.`;
  const person = hasOtherApplications
    ? "Their other applications are kept."
    : "It is their only application, so their profile and email history are deleted too.";
  return `${application} ${person} This can't be undone.`;
}

export function DeleteCandidateDialog({
  open,
  candidateName,
  positionTitle,
  hasOtherApplications,
  pending,
  error,
  onConfirm,
  onCancel,
}: DeleteCandidateDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      title={`Delete ${candidateName}?`}
      description={whatIsDeleted(positionTitle, hasOtherApplications)}
      confirmLabel="Delete candidate"
      danger
      loading={pending}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {error && (
        <ErrorAlert className="mt-3.5" title="Couldn’t delete this candidate" message={error} />
      )}
    </ConfirmDialog>
  );
}

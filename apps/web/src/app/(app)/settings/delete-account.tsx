import { deleteAccount } from "@/app/(app)/settings/actions";
import { ConfirmButton } from "@/components/confirm-button";

export function DeleteAccount() {
  return (
    <ConfirmButton
      label="Delete account…"
      warning="This permanently deletes your account and every workspace you're the only member of, with all their agents, documents and call records. It can't be undone."
      confirmLabel="Delete my account"
      pendingLabel="Deleting…"
      action={deleteAccount}
    />
  );
}

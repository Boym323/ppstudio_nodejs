"use client";

import { useActionState, useRef } from "react";
import { useFormStatus } from "react-dom";

import { updateClientNoteAction } from "@/features/admin/actions/client-actions";
import { initialUpdateClientNoteActionState } from "@/features/admin/actions/update-client-note-action-state";
import { type AdminArea } from "@/config/navigation";
import { usePreservedFormDraft } from "@/features/admin/components/use-preserved-form-draft";

export function AdminClientNoteForm({
  area,
  clientId,
  initialValue,
  expectedUpdatedAt,
}: {
  area: AdminArea;
  clientId: string;
  initialValue: string;
  expectedUpdatedAt: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [serverState, formAction] = useActionState(
    updateClientNoteAction,
    initialUpdateClientNoteActionState,
  );
  const preserveSubmittedDraft = usePreservedFormDraft(formRef, serverState);

  return (
    <form ref={formRef} action={formAction} onSubmit={preserveSubmittedDraft} className="space-y-2.5">
      <input type="hidden" name="area" value={area} />
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="expectedUpdatedAt" value={expectedUpdatedAt} />

      {serverState.status === "success" && serverState.successMessage ? (
        <div className="rounded-[1.25rem] border border-emerald-300/20 bg-emerald-400/10 px-4 py-3 text-sm leading-6 text-emerald-50">
          {serverState.successMessage}
        </div>
      ) : null}

      {serverState.status === "error" && serverState.formError ? (
        <div className="rounded-[1.25rem] border border-red-300/20 bg-red-400/10 px-4 py-3 text-sm leading-6 text-red-50">
          {serverState.formError}
          {serverState.conflict ? <button type="button" className="ml-2 underline" onClick={() => window.location.reload()}>Načíst aktuální stav</button> : null}
        </div>
      ) : null}

      <label className="block">
        <textarea
          name="internalNote"
          rows={3}
          maxLength={1000}
          defaultValue={initialValue}
          placeholder="Např. preferovaný kontakt, citlivost na čas, reakce po ošetření nebo provozní domluva."
          className="w-full rounded-[0.9rem] border border-white/10 bg-black/20 px-3.5 py-2.5 text-sm leading-6 text-white outline-none transition placeholder:text-white/32 focus:border-[var(--color-accent)]/60"
        />
        {serverState.fieldErrors?.internalNote ? (
          <p className="mt-2 text-sm text-red-300">{serverState.fieldErrors.internalNote}</p>
        ) : null}
      </label>

      <SubmitButton />
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      className="rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-semibold text-[var(--color-accent-contrast)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-70"
      disabled={pending}
    >
      {pending ? "Ukládám poznámku..." : "Uložit poznámku"}
    </button>
  );
}

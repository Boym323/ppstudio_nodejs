export type UpdateClientNoteActionState = {
  status: "idle" | "success" | "error";
  conflict?: boolean;
  successMessage?: string;
  formError?: string;
  fieldErrors?: Partial<Record<"internalNote", string>>;
};

export const initialUpdateClientNoteActionState: UpdateClientNoteActionState = {
  status: "idle",
};

export type UpdateVoucherSettingsActionState = {
  status: "idle" | "success" | "error";
  conflict?: boolean;
  successMessage?: string;
  formError?: string;
  fieldErrors?: Partial<Record<"voucherDefaultTemplateId" | "voucherDefaultValidityMonths", string>>;
};

export const initialUpdateVoucherSettingsActionState: UpdateVoucherSettingsActionState = {
  status: "idle",
};
